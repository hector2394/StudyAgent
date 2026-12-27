"""Score frozen rankings with the Python harness. No inference or database needed."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from random import Random
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from evals_py.metrics import average, hit_rate_at_k, mean_reciprocal_rank, recall_at_k
from evals_py.public.inputs import CORPUS_SIZE, SAMPLE_SIZE

PUBLIC = Path(__file__).resolve().parents[3] / "evals" / "public"
METHODS = ("vector", "unfiltered", "hybrid", "reranked")
RESAMPLES = 10_000
SEED = 2394
Paragraph = Annotated[int, Field(strict=True, ge=0, lt=CORPUS_SIZE)]


class Ranking(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-f0-9]{24}$")
    kind: Literal["bridge", "comparison"]
    gold: list[Paragraph] = Field(min_length=2, max_length=2)
    vector: list[Paragraph] = Field(max_length=8)
    unfiltered: list[Paragraph] = Field(min_length=24, max_length=24)
    hybrid: list[Paragraph] = Field(min_length=8, max_length=8)
    reranked: list[Paragraph] = Field(min_length=8, max_length=8)

    @model_validator(mode="after")
    def check_pool(self) -> Self:
        for ids in (self.gold, self.vector, self.unfiltered, self.hybrid, self.reranked):
            if len(set(ids)) != len(ids):
                raise ValueError(f"Duplicate paragraph in {self.id}")
        if self.vector != self.unfiltered[: len(self.vector)]:
            raise ValueError(f"Filtered ranks changed order in {self.id}")
        if not set(self.reranked).issubset(self.unfiltered):
            raise ValueError(f"Reranked paragraph outside candidate pool in {self.id}")
        return self

    def both(self, method: str, k: int = 5) -> bool:
        return set(self.gold).issubset(getattr(self, method)[:k])


def read_rankings(path: Path) -> list[Ranking]:
    rows = [Ranking.model_validate_json(line) for line in path.read_bytes().splitlines()]
    if len({r.id for r in rows}) != len(rows):
        raise ValueError("Duplicate question ID")
    if len(rows) != SAMPLE_SIZE:
        raise ValueError(f"Expected {SAMPLE_SIZE} rankings, received {len(rows)}")
    return rows


def encode(rows: list[Ranking]) -> bytes:
    return "".join(row.model_dump_json() + "\n" for row in rows).encode()


def compare(reference: list[Ranking], rebuilt: list[Ranking]) -> None:
    differences = [
        original.id for original, current in zip(reference, rebuilt, strict=True)
        if original != current
    ]
    if differences:
        raise ValueError(
            f"{len(differences)} questions differ from the saved rankings. "
            f"First differing ID: {differences[0]}"
        )


def metrics(rows: list[Ranking], method: str) -> dict[str, float]:
    pairs = [([str(i) for i in getattr(r, method)[:8]], [str(i) for i in r.gold]) for r in rows]
    return {
        "hits_at_5": int(sum(hit_rate_at_k(ids, gold, 5) for ids, gold in pairs)),
        "both_at_5": sum(r.both(method) for r in rows),
        "recall_at_5": average([recall_at_k(ids, gold, 5) for ids, gold in pairs]),
        "mrr_at_8": average([mean_reciprocal_rank(ids, gold) for ids, gold in pairs]),
    }


def interval(values: list[int]) -> dict[str, float]:
    # Reset the seed for each contrast so all use the same resampled question indices.
    rng = Random(SEED)
    n = len(values)
    estimates = sorted(sum(rng.choices(values, k=n)) / n for _ in range(RESAMPLES))
    return {"low": estimates[RESAMPLES // 40], "high": estimates[-1 - RESAMPLES // 40]}


def paired(rows: list[Ranking], candidate: str, baseline: str) -> dict[str, int | float]:
    changes = [r.both(candidate) - r.both(baseline) for r in rows]
    return {
        "gains": changes.count(1),
        "losses": changes.count(-1),
        "delta": sum(changes) / len(rows),
        **interval(changes),
    }


def summarize(rows: list[Ranking]) -> dict[str, object]:
    slices = {kind: [r for r in rows if r.kind == kind] for kind in ("bridge", "comparison")}
    return {
        "rankings_sha256": hashlib.sha256(encode(rows)).hexdigest(),
        "questions": len(rows),
        "paragraphs": CORPUS_SIZE,
        "empty_vector": sum(not r.vector for r in rows),
        "both_in_pool": sum(r.both("unfiltered", 24) for r in rows),
        "scores": {name: metrics(rows, name) for name in METHODS},
        "both_at_5_intervals": {
            name: interval([int(r.both(name)) for r in rows]) for name in METHODS
        },
        "by_kind": {
            kind: {"n": len(group), **{m: sum(r.both(m) for r in group) for m in METHODS}}
            for kind, group in slices.items()
        },
        "paired": {
            "remove_cutoff": paired(rows, "unfiltered", "vector"),
            "add_keywords": paired(rows, "hybrid", "unfiltered"),
            "rerank_pool": paired(rows, "reranked", "unfiltered"),
        },
    }


if __name__ == "__main__":
    print(json.dumps(summarize(read_rankings(PUBLIC / "rankings.jsonl")), indent=2))
