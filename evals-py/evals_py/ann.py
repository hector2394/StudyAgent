"""Audit filtered vector lookups against the exact, thresholded reference."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
from collections import Counter
from pathlib import Path
from statistics import median
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

BASE = Path(__file__).resolve().parents[2] / "evals" / "ann"
# SHA256 of [id, gold, vector] arrays in the pinned public retrieval study.
REFERENCE = "b22ba1eb9afcdd0bcb4ed79f333bb624fed94eab6960b3f5974718fef87e3385"
# The expanded reference was computed independently with float64 cosine scores.
BROAD_REFERENCE = "a44bd9f2cfe0e73ab049eca97f06a76748f49031ec330c497e137b230de768c8"
SCOPES = ("single", "narrow", "broad", "broad_after", "low_cost", "low_cost_after")
Position = Annotated[int, Field(ge=0, lt=10176)]
CounterValue = Annotated[int, Field(ge=0)]


class Lookup(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    scope: Literal["single", "narrow", "broad", "broad_after", "low_cost", "low_cost_after"]
    arm: Literal["exact", "default", "strict", "ef100"]
    n: int
    ids: list[Position] = Field(max_length=8)
    path: Literal[
        "Seq Scan", "Bitmap Heap Scan", "chunks_document_id_idx",
        "chunks_user_id_idx", "chunks_embedding_idx",
    ]
    us: CounterValue
    filtered: CounterValue
    cutoff: CounterValue | None = None
    hits: CounterValue
    reads: CounterValue


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    graph: int
    id: str
    gold: list[Position] = Field(min_length=2, max_length=2)
    runs: list[Lookup] = Field(min_length=19, max_length=19)

    def lookup(self, scope: str, arm: str) -> Lookup:
        return next(r for r in self.runs if r.scope == scope and r.arm == arm)


def check_graph(questions: list[Question], graph: int) -> None:
    arms = ["exact", "strict", "default"] if graph == 2 else ["exact", "default", "strict"]
    sequence = []
    order = list(SCOPES)
    if graph == 2:
        order[2:4], order[4:] = reversed(order[2:4]), reversed(order[4:])
    for scope in order:
        expected = arms.copy()
        if scope == "low_cost":
            expected.insert(graph, "ef100")
        sequence.extend((scope, arm) for arm in expected)
    references = {"single": [], "broad": []}
    for i, q in enumerate(questions):
        if q.graph != graph or [(r.scope, r.arm) for r in q.runs] != sequence:
            raise ValueError("Unexpected graph or arm order")
        for r in q.runs:
            if r.n != i or len(set(r.ids)) != len(r.ids):
                raise ValueError("Out-of-order query or duplicate neighbour")
            if r.scope.endswith("_after") != (r.cutoff is not None):
                raise ValueError("Missing or unexpected post-limit count")
            if r.cutoff is not None and r.cutoff + len(r.ids) > 8:
                raise ValueError("More than eight candidates reached the cutoff")
            restricted = r.scope in ("single", "narrow")
            if restricted and any(idx >= 2544 for idx in r.ids):
                raise ValueError("An unselected document contributed a result")
            exact = q.lookup("single" if restricted else "broad", "exact").ids
            if r.arm == "exact" and (r.ids != exact or r.path != "Seq Scan"):
                raise ValueError("Exact query changed")
            if len(exact) < 8 and not set(r.ids).issubset(exact):
                raise ValueError("Unexpected result above the cutoff")
        for scope, rows in references.items():
            rows.append([q.id, q.gold, q.lookup(scope, "exact").ids])

    for scope, digest in [("single", REFERENCE), ("broad", BROAD_REFERENCE)]:
        encoded = json.dumps(references[scope], separators=(",", ":")).encode()
        if hashlib.sha256(encoded).hexdigest() != digest:
            raise ValueError(f"Reference questions, labels or exact results changed for {scope}")


def score(exact: list[int], result: list[int], gold: list[int]) -> dict[str, int]:
    return {
        "available": len(exact),
        "recovered": len(set(exact) & set(result)),
        "different": int(set(exact) != set(result)),
        "underfilled": int(len(result) < len(exact)),
        "becameEmpty": int(bool(exact) and not result),
        "both": int(set(gold).issubset(result)),
    }


def describe(graph: list[Question], scope: str, arm: str) -> dict:
    runs = [q.lookup(scope, arm) for q in graph]
    totals: Counter[str] = Counter()
    for q, r in zip(graph, runs, strict=True):
        totals.update(score(q.lookup(scope, "exact").ids, r.ids, q.gold))
    durations = sorted(r.us for r in runs)
    short = [r.filtered for r in runs if len(r.ids) < 8]
    return {
        **totals,
        "recallPercent": round(100 * totals["recovered"] / totals["available"], 2),
        "plans": dict(Counter(r.path for r in runs)),
        "p50us": median(durations),
        "p95us": durations[math.ceil(0.95 * len(runs)) - 1],
        "returnedUnderEight": len(short),
        "medianFilteredUnderEight": median(short) if short else None,
        "filtered": sum(r.filtered for r in runs),
        "removedAfterLimit": sum(r.cutoff for r in runs if r.cutoff is not None),
        "sharedHits": sum(r.hits for r in runs),
        "sharedReads": sum(r.reads for r in runs),
    }


def paired(graphs: list[list[Question]], scope: str, arm: str = "strict") -> dict:
    """Resample questions with all three graphs and both strategies kept together."""
    recovered = lost = gains = losses = 0
    pairs: list[tuple[int, int]] = []
    for group in zip(*graphs, strict=True):
        delta = total = 0
        for q in group:
            ref = set(q.lookup(scope, "exact").ids)
            before = set(q.lookup(scope, "default").ids)
            after = set(q.lookup(scope, arm).ids)
            recovered += len((after - before) & ref)
            lost += len((before - after) & ref)
            gains += int(set(q.gold) <= after and not set(q.gold) <= before)
            losses += int(set(q.gold) <= before and not set(q.gold) <= after)
            total += len(ref)
            delta += len(after & ref) - len(before & ref)
        pairs.append((delta, total))

    def difference(sample: list[tuple[int, int]]) -> float:
        available = sum(d for _, d in sample)
        if not available:
            raise ValueError("No exact neighbours")
        return round(100 * sum(n for n, _ in sample) / available, 2)

    rng = random.Random(2394)
    draws = sorted(difference(rng.choices(pairs, k=len(pairs))) for _ in range(10_000))
    return {
        "sameRanking": sum(
            q.lookup(scope, "default").ids == q.lookup(scope, arm).ids
            for graph in graphs for q in graph
        ),
        "recovered": recovered,
        "lost": lost,
        "bothGains": gains,
        "bothLosses": losses,
        "deltaPP": difference(pairs),
        "intervalPP": [draws[250], draws[9749]],
    }


def report(directory: Path = BASE) -> dict:
    graphs = []
    hashes = []
    for i in range(1, 4):
        raw = (directory / f"graph-{i}.jsonl").read_bytes().replace(b"\r\n", b"\n")
        rows = [Question.model_validate_json(line) for line in raw.splitlines()]
        check_graph(rows, i)
        graphs.append(rows)
        hashes.append(hashlib.sha256(raw).hexdigest())
    scopes = {}
    for scope in SCOPES:
        alternatives = ["strict", "ef100"] if scope == "low_cost" else ["strict"]
        scopes[scope] = {
            "graphs": [
                {a: describe(graph, scope, a) for a in ["exact", "default", *alternatives]}
                for graph in graphs
            ],
            "vsDefault": {a: paired(graphs, scope, a) for a in alternatives},
        }
        if scope.endswith("_after"):
            before = scope.removesuffix("_after")
            scopes[scope]["sameRankingAsOriginal"] = {
                arm: [
                    sum(q.lookup(scope, arm).ids == q.lookup(before, arm).ids for q in graph)
                    for graph in graphs
                ]
                for arm in ("exact", "default", "strict")
            }
    return {"sha256": hashes, "scopes": scopes}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="?", type=Path, default=BASE)
    print(json.dumps(report(parser.parse_args().directory), indent=2))
