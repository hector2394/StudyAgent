"""Rebuild the public search results without the app's secrets or hosted services."""

from __future__ import annotations

import json
from pathlib import Path
from time import perf_counter

from evals_py.public.inference import Model, embed, rerank
from evals_py.public.inputs import ARTIFACTS, load_corpus
from evals_py.public.report import PUBLIC, Ranking, compare, encode, read_rankings, summarize
from evals_py.public.search import search

RESULTS = Path(__file__).resolve().parents[3] / "evals" / "results"


def main() -> None:
    cache = RESULTS / "public"
    cache.mkdir(parents=True, exist_ok=True)
    for name, artifact in ARTIFACTS.items():
        artifact.fetch(cache / name)
    passages, queries = load_corpus(cache)

    started = perf_counter()
    vectors = embed(Model(cache, "encoder"), passages + [q.text for q in queries])
    print(f"Encoded {len(vectors)} inputs in {perf_counter() - started:.1f}s", flush=True)
    candidates = search(passages, queries, vectors)
    print(f"Retrieved candidates for {len(queries)} questions", flush=True)
    reranker = Model(cache, "reranker")
    rows: list[Ranking] = []
    for query, ranking in zip(queries, candidates, strict=True):
        if len(ranking.unfiltered) != 24 or any(
            i < 0 or i >= len(passages) for i in ranking.unfiltered + ranking.hybrid + ranking.vector
        ):
            raise ValueError(f"Unexpected candidate pool for {query.id}")
        ordered = rerank(reranker, query.text, passages, ranking.unfiltered)
        rows.append(Ranking(
            id=query.id,
            kind=query.kind,
            gold=list(query.gold),
            vector=ranking.vector,
            unfiltered=ranking.unfiltered,
            hybrid=ranking.hybrid,
            reranked=ordered[:8],
        ))

    output = RESULTS / "public.jsonl"
    output.write_bytes(encode(rows))
    print(f"Retrieval experiment completed in {perf_counter() - started:.1f}s")
    print(json.dumps(summarize(rows), indent=2))
    compare(read_rankings(PUBLIC / "rankings.jsonl"), read_rankings(output))
    print(f"All {len(rows)} rankings match the reference.")


if __name__ == "__main__":
    main()
