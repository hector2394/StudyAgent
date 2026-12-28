"""Replay a fixed retrieval comparison with a loopback model and the StudyAgent RAG prompt."""

import hashlib
import json
from pathlib import Path
import re
import string
import subprocess
from typing import Annotated, Literal

import pyarrow.parquet as parquet
from pydantic import BaseModel, ConfigDict, Field

from evals_py.public.inputs import ARTIFACTS, load_corpus
from evals_py.public.report import PUBLIC, encode, read_rankings
from replay import MODES, report

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "evals" / "results" / "answers"
REFERENCE = "2e09cb8d628bb901c9ee7c665113721b2baac56ec3e320fade4deee37e804ce6"
Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class Textual(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    answer: Digest
    cited: list[Annotated[str, Field(pattern=r"^(?:Fuente )?[1-5]$")]] = Field(min_length=1, max_length=5)


class Prediction(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    input: Digest
    status: Literal["answer", "abstain", "invalid", "length"]
    answer: Digest | None
    textual: Textual | None = None
    cited: list[int] = Field(max_length=5)


def reference_digest(answer: str) -> str:
    text = answer.lower().translate(str.maketrans("", "", string.punctuation))
    key = " ".join(re.sub(r"\b(a|an|the)\b", " ", text).split())
    if not key:
        raise ValueError("Empty reference answer")
    return hashlib.sha256(key.encode()).hexdigest()


def rebuild() -> list[dict]:
    cache = PUBLIC.parent / "results" / "public"
    cache.mkdir(parents=True, exist_ok=True)
    split = cache / "validation.parquet"
    ARTIFACTS[split.name].fetch(split)
    paragraphs, questions = load_corpus(cache)
    rankings = read_rankings(PUBLIC / "rankings.jsonl")
    if hashlib.sha256(encode(rankings)).hexdigest() != REFERENCE:
        raise ValueError("Use the pinned retrieval rankings")

    inputs = []
    order = []
    rows = []
    for i, (q, r) in enumerate(zip(questions, rankings, strict=True)):
        if q.id != r.id or list(q.gold) != r.gold:
            raise ValueError(f"Question or labels changed at {i}")
        row = {"id": q.id, "gold": r.gold}
        rows.append(row)
        for mode in MODES if i % 2 == 0 else reversed(MODES):
            ids = getattr(r, mode)[:5]
            row[mode] = {"ids": ids}
            inputs.append({"question": q.text, "passages": [paragraphs[k] for k in ids]})
            order.append(row[mode])

    # The generator receives no IDs, rank scores, answers or support labels.
    for variant, flags in (("plain", []), ("constrained", ["--constrained"])):
        proc = subprocess.run(
            ["node", "--import", "tsx", "evals/answers/generate.ts", *flags],
            cwd=ROOT, input=json.dumps(inputs).encode(), stdout=subprocess.PIPE, check=True,
        )
        for record, line in zip(order, proc.stdout.splitlines(), strict=True):
            pred = Prediction.model_validate_json(line)
            if (pred.status == "answer") != (pred.answer is not None):
                raise ValueError("Inconsistent answer")
            if len(set(pred.cited)) != len(pred.cited) or any(k < 1 or k > 5 for k in pred.cited):
                raise ValueError("Invalid source numbers")
            if not pred.answer and pred.cited:
                raise ValueError("Sources without an answer")
            if pred.textual and (pred.status != "invalid" or variant != "plain"):
                raise ValueError("Unexpected alternative citation format")
            record[variant] = pred.model_dump(exclude_unset=True)

    labels = parquet.read_table(split, columns=["id", "answer"]).to_pylist()
    answers = {label["id"]: label["answer"] for label in labels}
    for row in rows:
        row["target"] = reference_digest(answers[row["id"]])
    return rows


if __name__ == "__main__":
    results = rebuild()
    output = RESULTS / "comparison.json"
    lines = [json.dumps(row, separators=(",", ":")) for row in results]
    output.write_bytes(("[\n" + ",\n".join(lines) + "\n]\n").encode())
    report(results)
    reference = Path(__file__).with_name("comparison.json")
    if json.loads(reference.read_text(encoding="utf-8")) != results:
        raise ValueError(f"Inputs or predictions changed. Inspect {output}")
