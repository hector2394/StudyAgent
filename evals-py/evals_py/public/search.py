"""Run StudyAgent's retrieval migrations in a throwaway PostgreSQL instance."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from pydantic import BaseModel

from evals_py.public.inputs import Query

IMAGE = "pgvector/pgvector:0.8.1-pg17@sha256:3e8b3adfd27b5707128f60956f62a793c3c9326ea8cfaf0eab7adccb5d700b21"
MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"
SQL = Path(__file__).parent
START = """set -eu
initdb -D /tmp/pg -A peer --auth-host=reject --locale=C.UTF-8 >/dev/null
pg_ctl -D /tmp/pg -l /tmp/server.log -o "-k /tmp -c listen_addresses=''" -w start >/dev/null
psql -h /tmp -XqAt -v ON_ERROR_STOP=1 <<'END_SQL'
create role authenticated;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select '00000000-0000-4000-8000-000000000001'::uuid
$$;
grant usage on schema auth to authenticated;
"""


class Candidates(BaseModel):
    ordinal: int
    vector: list[int]
    unfiltered: list[int]
    hybrid: list[int]


def search(
    passages: list[str], queries: list[Query], embeddings: NDArray[np.float32]
) -> list[Candidates]:
    docker = shutil.which("docker")
    if not docker:
        raise RuntimeError("Docker is required to run the public pgvector benchmark")
    program = _program(passages + [q.text for q in queries], embeddings, len(passages))
    command = [docker, "run", "--rm", "-i", "--network=none", "--user=postgres", IMAGE, "bash", "-s"]
    run = subprocess.run(
        command, input=program.encode(), stdout=subprocess.PIPE, timeout=300, check=True
    )
    results = [Candidates.model_validate_json(line) for line in run.stdout.splitlines()]
    if [r.ordinal for r in results] != list(range(len(queries))):
        raise ValueError("Missing or out-of-order SQL results")
    return results


def _program(texts: list[str], embeddings: NDArray[np.float32], size: int) -> str:
    migrations = ["001_initial_schema.sql", "002_match_chunks.sql", "004_match_chunks_hybrid.sql"]
    sections = [START, *((MIGRATIONS / name).read_text(encoding="utf-8") for name in migrations)]
    sections += [
        "create temp table inputs (ordinal int, body text, embedding vector(1536));",
        "copy inputs from stdin;",
    ]
    for index, (text, vector) in enumerate(zip(texts, embeddings, strict=True)):
        # Hex keeps arbitrary passage text out of psql's command language.
        values = ",".join(map(str, vector.tolist())) + ",0" * (1536 - len(vector))
        sections.append(f"{index}\t{text.encode().hex()}\t[{values}]")
    sections += [
        r"\.",
        f"\\set size {size}",
        (SQL / "retrieve.sql").read_text(encoding="utf-8"),
        "END_SQL",
    ]
    return "\n".join(sections) + "\n"
