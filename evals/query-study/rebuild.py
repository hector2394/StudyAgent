"""Rebuild experiment inputs and pgvector rankings with the public benchmark environment."""

import hashlib
import json
import subprocess
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from evals_py.public.inference import Model, embed, rerank
from evals_py.public.inputs import ARTIFACTS, Query, load_corpus
from evals_py.public.report import PUBLIC, Ranking, interval, read_rankings
from evals_py.public.search import search

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "evals" / "results" / "query-study"
CACHE = PUBLIC.parent / "results" / "public"
MODES = ("none", "rewrite", "hyde")


class Output(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=2048)
    status: Literal["unchanged", "changed", "invalid"]


class Pair(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    rewrite: Output
    hyde: Output


def generate(questions: list[Query], *, hyde_only: bool = False) -> list[bytes]:
    args = ["node", "--import", "tsx", "evals/query-study/generate.ts"]
    if hyde_only:
        args.append("--hyde-only")
    payload = [{"id": q.id, "text": q.text} for q in questions]
    result = subprocess.run(
        args, cwd=ROOT, input=json.dumps(payload).encode(), stdout=subprocess.PIPE,
        timeout=8 * 3600, check=True,
    )
    return result.stdout.splitlines()


def rerank_pools(
    rows: list[dict], passages: list[str], questions: list[Query], reference: list[Ranking]
) -> None:
    for name in ("reranker.onnx", "reranker.json"):
        ARTIFACTS[name].fetch(CACHE / name)
    model = Model(CACHE, "reranker")
    for row, q, baseline in zip(rows, questions, reference, strict=True):
        direct = row["none"]
        if row["id"] != q.id or q.id != baseline.id or direct["ids"] != baseline.unfiltered:
            raise ValueError(f"Candidate drift for {q.id}")
        # The direct order was computed on precisely this pool and question.
        direct["reranked"] = baseline.reranked
        for mode in MODES[1:]:
            pool = row[mode]
            ordered = rerank(model, q.text, passages, pool["ids"])
            pool["reranked"] = ordered[:8]
            pool["delta_reranked5"] = (
                int(set(q.gold).issubset(ordered[:5])) - int(baseline.both("reranked"))
            )


def rebuild() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    RESULTS.mkdir(parents=True, exist_ok=True)
    for name in ("validation.parquet", "encoder.onnx", "encoder.json"):
        ARTIFACTS[name].fetch(CACHE / name)
    passages, questions = load_corpus(CACHE)
    reference = read_rankings(PUBLIC / "rankings.jsonl")
    pairs = [Pair.model_validate_json(line) for line in generate(questions)]
    originals = [q.text for q in questions]
    for q, pair, baseline in zip(questions, pairs, reference, strict=True):
        if q.id != pair.id or q.id != baseline.id or list(q.gold) != baseline.gold:
            raise ValueError(f"Question or labels changed for {q.id}")
        for output in (pair.rewrite, pair.hyde):
            if (output.status == "changed") != (output.text != q.text):
                raise ValueError(f"Unexpected transform status for {q.id}")

    # Keep the generated hypotheses local. The saved study uses only their ranks.
    (RESULTS / "query-inputs.json").write_text(
        json.dumps([p.model_dump() for p in pairs], indent=2), encoding="utf-8"
    )
    texts = originals + [p.rewrite.text for p in pairs] + [p.hyde.text for p in pairs]
    vectors = embed(Model(CACHE, "encoder"), passages + texts)
    candidates = search(passages, questions * len(MODES), vectors)
    rows = []
    for i, (q, pair, baseline) in enumerate(zip(questions, pairs, reference, strict=True)):
        if candidates[i].unfiltered != baseline.unfiltered or candidates[i].vector != baseline.vector:
            raise ValueError(f"Baseline drift for {q.id}")
        row = {"id": q.id, "gold": list(q.gold)}
        for j, mode in enumerate(MODES):
            index = j * len(questions) + i
            ranks = candidates[index]
            ids = ranks.unfiltered
            if (len(ids) != 24 or len(set(ids)) != 24 or any(k < 0 or k >= len(passages) for k in ids)
                    or ranks.vector != ids[:len(ranks.vector)]):
                raise ValueError(f"Invalid candidate list for {q.id}")
            row[mode] = {
                "status": "direct" if mode == "none" else getattr(pair, mode).status,
                "digest": hashlib.sha256(texts[index].encode()).hexdigest(),
                "above": len(ranks.vector),
                "ids": ids,
            }
        for mode in MODES[1:]:
            for k in (5, 24):
                row[mode][f"delta{k}"] = (
                    int(set(q.gold).issubset(row[mode]["ids"][:k]))
                    - int(set(q.gold).issubset(row["none"]["ids"][:k]))
                )
        rows.append(row)

    rerank_pools(rows, passages, questions, reference)
    save_rankings(rows)


def save_rankings(rows: list[dict]) -> None:
    output = RESULTS / "query-rankings.json"
    lines = [json.dumps(row, separators=(",", ":")) for row in rows]
    output.write_bytes(("[\n" + ",\n".join(lines) + "\n]\n").encode())
    for metric in ("delta24", "delta5", "delta_reranked5"):
        for mode in MODES[1:]:
            changes = [r[mode][metric] for r in rows]
            print(mode, metric, "gains", changes.count(1), "losses", changes.count(-1), interval(changes))
    print("Ranking SHA-256", hashlib.sha256(output.read_bytes()).hexdigest())
    reference = json.loads(Path(__file__).with_name("rankings.json").read_text(encoding="utf-8"))
    if rows != reference:
        raise ValueError(f"Rankings or transform digests changed. Inspect {output}")


if __name__ == "__main__":
    rebuild()
