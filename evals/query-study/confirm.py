"""Confirm one fusion rule on the next 256 questions in the frozen split."""

import hashlib
import json
from pathlib import Path

import pyarrow.parquet as parquet
from pydantic import BaseModel, ConfigDict

from evals_py.public.inference import Model, embed, rerank
from evals_py.public.inputs import ARTIFACTS, EXAMPLES, SAMPLE_SIZE, Example, Query, load_corpus, pool
from evals_py.public.report import interval
from evals_py.public.search import search
from rebuild import CACHE, RESULTS, Output, generate


class Generation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    hyde: Output


def confirmation_sample() -> tuple[list[str], list[Query]]:
    CACHE.mkdir(parents=True, exist_ok=True)
    ARTIFACTS["validation.parquet"].fetch(CACHE / "validation.parquet")
    table = parquet.read_table(CACHE / "validation.parquet")
    ids = table.column("id").to_pylist()
    if len(set(ids)) != EXAMPLES or len(ids) != EXAMPLES:
        raise ValueError("Unexpected validation split")
    order = sorted(range(EXAMPLES), key=lambda i: hashlib.sha256(ids[i].encode()).digest())
    sample = table.take(order[SAMPLE_SIZE : 2 * SAMPLE_SIZE]).to_pylist()
    passages, questions = pool([Example.model_validate(r) for r in sample])
    first_passages, first_questions = load_corpus(CACHE)
    if {q.id for q in questions} & {q.id for q in first_questions}:
        raise ValueError("Repeated development IDs")
    title = {p.split("\n", 1)[0] for p in first_passages}
    common = sum(p.split("\n", 1)[0] in title for p in passages)
    repeats = len({q.text for q in questions} & {q.text for q in first_questions})
    print(f"{len(questions)} questions, {len(passages)} paragraphs, {common} shared titles, "
          f"{repeats} repeated question texts")
    if repeats or len(passages) != 2541 or len(set(q.text for q in questions)) != SAMPLE_SIZE:
        raise ValueError("Unexpected confirmation sample")
    return passages, questions


def hypotheses(questions: list[Query]) -> list[Generation]:
    RESULTS.mkdir(parents=True, exist_ok=True)
    records = [Generation.model_validate_json(line) for line in generate(questions, hyde_only=True)]
    for q, record in zip(questions, records, strict=True):
        if record.id != q.id or (record.hyde.status == "changed") != (record.hyde.text != q.text):
            raise ValueError(f"Incorrect input for {q.id}")
    output = RESULTS / "confirmation-inputs.json"
    output.write_text(json.dumps([r.model_dump() for r in records]), encoding="utf-8")
    return records


def fuse(direct: list[int], hyde: list[int]) -> list[int]:
    scores: dict[int, float] = {}
    for ranking in (direct, hyde):
        for rank, index in enumerate(ranking, start=1):
            scores[index] = scores.get(index, 0) + 1 / (60 + rank)
    position = {index: rank for rank, index in enumerate(direct)}
    return sorted(scores, key=lambda i: (-scores[i], position.get(i, 24), i))[:24]


def evaluate(passages: list[str], questions: list[Query], records: list[Generation]) -> list[dict]:
    for name in ("encoder.onnx", "encoder.json", "reranker.onnx", "reranker.json"):
        ARTIFACTS[name].fetch(CACHE / name)
    texts = [q.text for q in questions] + [r.hyde.text for r in records]
    vectors = embed(Model(CACHE, "encoder"), passages + texts)
    candidates = search(passages, questions * 2, vectors)
    model = Model(CACHE, "reranker")
    rows = []
    for i, (q, record) in enumerate(zip(questions, records, strict=True)):
        direct = candidates[i].unfiltered
        hyde = candidates[i + SAMPLE_SIZE].unfiltered
        for ids in (direct, hyde):
            if len(ids) != 24 or len(set(ids)) != 24 or not all(0 <= k < len(passages) for k in ids):
                raise ValueError(f"Invalid candidate list for {q.id}")
        merged = fuse(direct, hyde)
        original_order = rerank(model, q.text, passages, direct)[:8]
        fused_order = rerank(model, q.text, passages, merged)[:8]
        gold = set(q.gold)
        rows.append({
            "id": q.id,
            "gold": list(q.gold),
            "direct": {"ids": direct, "reranked": original_order},
            "hyde": {
                "status": record.hyde.status,
                "digest": hashlib.sha256(record.hyde.text.encode()).hexdigest(),
                "ids": hyde,
            },
            "fused": {"ids": merged, "reranked": fused_order},
            "delta24": int(gold.issubset(merged)) - int(gold.issubset(direct)),
            "delta_reranked5": int(gold.issubset(fused_order[:5])) - int(gold.issubset(original_order[:5])),
        })
        if (i + 1) % 32 == 0:
            print("Reranked", i + 1, "pairs", flush=True)
    return rows


def save(rows: list[dict]) -> None:
    output = RESULTS / "confirmation.json"
    lines = [json.dumps(row, separators=(",", ":")) for row in rows]
    output.write_bytes(("[\n" + ",\n".join(lines) + "\n]\n").encode())
    for metric in ("delta24", "delta_reranked5"):
        changes = [r[metric] for r in rows]
        print(metric, "gains", changes.count(1), "losses", changes.count(-1), interval(changes))
    print("Ranking SHA-256", hashlib.sha256(output.read_bytes()).hexdigest())
    reference = json.loads(Path(__file__).with_name("confirmation.json").read_text(encoding="utf-8"))
    if rows != reference:
        raise ValueError(f"Confirmation inputs or rankings changed. Inspect {output}")


if __name__ == "__main__":
    corpus, sample = confirmation_sample()
    save(evaluate(corpus, sample, hypotheses(sample)))
