"""Rebuild the filtered-search experiment with the public benchmark inputs."""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
import pyarrow.parquet as parquet
from evals_py.public.inference import Model, embed
from evals_py.public.inputs import ARTIFACTS, CORPUS_SIZE, Example, Query, load_corpus
from evals_py.public.search import IMAGE, START
from numpy.typing import NDArray

from ann_plans import Scope, arms, collect, scopes, settings

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "evals" / "results"
MIGRATIONS = ROOT / "supabase" / "migrations"


def distractors(cache: Path, passages: list[str], queries: list[Query]) -> list[str]:
    table = parquet.read_table(cache / "validation.parquet")
    ids = table.column("id").to_pylist()
    included = {q.id for q in queries}
    seen = {text.split("\n", 1)[0] for text in passages}
    extras: list[str] = []
    order = sorted(range(len(ids)), key=lambda i: hashlib.sha256(ids[i].encode()).digest())
    for i in order:
        if ids[i] in included:
            continue
        row = Example.model_validate(table.slice(i, 1).to_pylist()[0])
        for title, sentences in zip(row.context.title, row.context.sentences, strict=True):
            if title in seen:
                continue
            seen.add(title)
            extras.append(f"{title}\n{''.join(sentences)}")
            if len(extras) == 7 * CORPUS_SIZE:
                return extras
    raise ValueError("Too few distinct distractor titles")


def inputs(cache: Path) -> tuple[list[str], list[Query], NDArray[np.float32]]:
    for name in ("encoder.json", "encoder.onnx", "validation.parquet"):
        ARTIFACTS[name].fetch(cache / name)
    passages, queries = load_corpus(cache)
    extras = distractors(cache, passages, queries)
    model = Model(cache, "encoder")
    # Keep batch boundaries for the original passages and questions.
    baseline = embed(model, passages + [q.text for q in queries])
    vectors = np.concatenate((baseline, embed(model, extras)))
    return passages + [q.text for q in queries] + extras, queries, vectors


def experiment(scope: Scope, graph: int, lookup: str) -> str:
    if scope.after_limit:
        lookup = lookup.replace("from match_chunks(", "from trial_match_chunks(")
    statements = [f"""
select count(*) from chunks;
set role authenticated;
select count(*) from chunks;
reset role;
select array_agg(id order by doc) as selected from targets where doc < {scope.selected} \\gset
set random_page_cost = {scope.cost};
"""]
    for name in arms(scope, graph):
        indexes, ef, iteration = settings(name)
        statements.append(f"""
discard plans;
set enable_indexscan = {indexes};
set enable_bitmapscan = {indexes};
set hnsw.ef_search = {ef};
set hnsw.iterative_scan = {iteration};
set role authenticated;
select json_build_array(cardinality(:'selected'::uuid[]), current_setting('random_page_cost'),
  current_setting('enable_indexscan'), current_setting('enable_bitmapscan'),
  current_setting('hnsw.ef_search'), current_setting('hnsw.iterative_scan'));
{lookup}
\\g /dev/null
reset role;
set auto_explain.log_min_duration = 0;
set role authenticated;
{lookup};
reset role;
set auto_explain.log_min_duration = -1;
""")
    return "\n".join(statements)


def program(texts: list[str], vectors: NDArray[np.float32], count: int, graph: int) -> bytes:
    migrations = ["001_initial_schema.sql", "002_match_chunks.sql", "004_match_chunks_hybrid.sql"]
    lines = [START, *((MIGRATIONS / name).read_text(encoding="utf-8") for name in migrations)]
    lines += [
        "create temp table inputs (doc int, ordinal int, body text, embedding vector(384));",
        "copy inputs from stdin;",
    ]
    if vectors.shape != (8 * CORPUS_SIZE + count, 384) or not np.isfinite(vectors).all():
        raise ValueError("Invalid benchmark embeddings")
    for i, (text, vector) in enumerate(zip(texts, vectors, strict=True)):
        if CORPUS_SIZE <= i < CORPUS_SIZE + count:
            doc, ordinal = -1, i - CORPUS_SIZE
        else:
            doc, ordinal = divmod(i if i < CORPUS_SIZE else i - count, CORPUS_SIZE)
        values = ",".join(format(x, ".9g") for x in vector.tolist())
        lines.append(f"{doc}\t{ordinal}\t{text.encode().hex()}\t[{values}]")
    sql = Path(__file__).parent
    insert = (sql / "insert.sql").read_text(encoding="utf-8")
    lookup = (sql / "lookup.sql").read_text(encoding="utf-8").strip()
    lines += [r"\.", (sql / "prepare.sql").read_text(encoding="utf-8")]
    lines += [
        "select json_build_array(current_setting('server_version'), extversion) "
        "from pg_extension where extname = 'vector';",
        f"\\set size {CORPUS_SIZE}",
    ]
    lines.append((sql / "cutoff.sql").read_text(encoding="utf-8"))
    loaded = 0
    for scope in scopes(graph):
        if scope.books > loaded:
            lines += [f"\\set lo {loaded}", f"\\set hi {scope.books - 1}", insert]
            loaded = scope.books
        lines.append(experiment(scope, graph, lookup))
    return "\n".join(lines + ["END_SQL", ""]).encode()


def measure(texts: list[str], vectors: NDArray[np.float32], count: int, graph: int) -> list[dict]:
    command = [
        "docker", "run", "--rm", "-i", "--network=none", "--user=postgres",
        "--cpus=2", "--memory=3g", "--shm-size=256m", IMAGE, "bash", "-s",
    ]
    completed = subprocess.run(
        command, input=program(texts, vectors, count, graph), capture_output=True,
        check=True, timeout=3600,
    )
    return collect(completed.stdout.decode(), completed.stderr.decode(), count, graph, CORPUS_SIZE)


def controls(vectors: NDArray[np.float32], count: int) -> dict[int, list[list[int]]]:
    """Cross-check PostgreSQL with exhaustive cosine scores on the eligible rows."""
    unit = vectors.astype(np.float64)
    unit /= np.linalg.norm(unit, axis=1, keepdims=True)
    split = CORPUS_SIZE + count
    documents = np.vstack((unit[:CORPUS_SIZE], unit[split:split + 3 * CORPUS_SIZE]))
    scores = unit[CORPUS_SIZE:split] @ documents.T
    result = {}
    for selected in (1, 4):
        eligible = scores[:, :selected * CORPUS_SIZE]
        order = np.argsort(-eligible, axis=1, kind="stable")[:, :8]
        result[selected] = [
            [int(k) for k in row if eligible[i, k] > 0.5] for i, row in enumerate(order)
        ]
    return result


def run(texts: list[str], queries: list[Query], vectors: NDArray[np.float32], output: Path) -> None:
    expected = controls(vectors, len(queries))
    for graph in range(1, 4):
        observations = measure(texts, vectors, len(queries), graph)
        # Group by question. Keep only positions and plan counters, never SQL logs or text.
        path = output / f"graph-{graph}.jsonl"
        with path.open("x", encoding="utf-8", newline="\n") as f:
            for i, query in enumerate(queries):
                batch = observations[i::len(queries)]
                for obs in batch:
                    if obs["arm"] == "exact":
                        selected = 1 if obs["scope"] in ("single", "narrow") else 4
                        if obs["ids"] != expected[selected][i]:
                            raise ValueError(f"Check cosine precision or ranking ties at question {i}")
                row = dict(graph=graph, id=query.id, gold=query.gold, runs=batch)
                print(json.dumps(row, separators=(",", ":")), file=f)
        print(f"Recorded {path.name}", flush=True)


if __name__ == "__main__":
    output = RESULTS / "ann"
    output.mkdir(parents=True, exist_ok=True)
    cache = output / "inputs"
    cache.mkdir(exist_ok=True)
    if any(output.glob("graph-*.jsonl")):
        raise FileExistsError("Choose a clean run directory before measuring again")
    run(*inputs(cache), output)
