"""Frozen inputs for the public retrieval experiment."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.request import urlopen

from pydantic import BaseModel

SAMPLE_SIZE = 256
EXAMPLES = 7405
CORPUS_SIZE = 2544
DATASET = "datasets/hotpotqa/hotpot_qa/resolve/1908d6afbbead072334abe2965f91bd2709910ab"
ENCODER = "sentence-transformers/all-MiniLM-L6-v2/resolve/1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
RERANKER = "cross-encoder/ms-marco-MiniLM-L6-v2/resolve/233902d25c440f23af6f7d6e94d2946bac0bee0a"


@dataclass(frozen=True)
class Artifact:
    path: str
    sha256: str

    def fetch(self, target: Path) -> None:
        if not target.exists():
            with urlopen(f"https://huggingface.co/{self.path}", timeout=90) as response:
                content = response.read()
            self.verify(content)
            target.write_bytes(content)
        else:
            self.verify(target.read_bytes())

    def verify(self, content: bytes) -> None:
        if hashlib.sha256(content).hexdigest() != self.sha256:
            raise ValueError(f"Checksum mismatch for {self.path}")


ARTIFACTS = {
    "validation.parquet": Artifact(
        f"{DATASET}/distractor/validation-00000-of-00001.parquet",
        "c20b638ca82b21d04fe12e14ff417ad05153d4d215a65de54497fca4e972f7c6",
    ),
    "encoder.onnx": Artifact(
        f"{ENCODER}/onnx/model.onnx",
        "6fd5d72fe4589f189f8ebc006442dbb529bb7ce38f8082112682524616046452",
    ),
    "reranker.onnx": Artifact(
        f"{RERANKER}/onnx/model.onnx",
        "5d3e70fd0c9ff14b9b5169a51e957b7a9c74897afd0a35ce4bd318150c1d4d4a",
    ),
    "encoder.json": Artifact(
        f"{ENCODER}/tokenizer.json",
        "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
    ),
    "reranker.json": Artifact(
        f"{RERANKER}/tokenizer.json",
        "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
    ),
}


class Context(BaseModel):
    title: list[str]
    sentences: list[list[str]]


class Support(BaseModel):
    title: list[str]


class Example(BaseModel):
    id: str
    type: Literal["bridge", "comparison"]
    question: str
    supporting_facts: Support
    context: Context


@dataclass(frozen=True)
class Query:
    id: str
    kind: Literal["bridge", "comparison"]
    text: str
    gold: tuple[int, int]


def load_corpus(directory: Path) -> tuple[list[str], list[Query]]:
    import pyarrow.parquet as parquet

    table = parquet.read_table(directory / "validation.parquet")
    ids = table.column("id").to_pylist()
    if len(set(ids)) != EXAMPLES or len(ids) != EXAMPLES:
        raise ValueError("Unexpected validation split")
    order = sorted(range(EXAMPLES), key=lambda i: hashlib.sha256(ids[i].encode()).digest())
    examples = [Example.model_validate(r) for r in table.take(order[:SAMPLE_SIZE]).to_pylist()]
    passages, queries = pool(examples)
    if len(passages) != CORPUS_SIZE:
        raise ValueError("Unexpected paragraph count")
    return passages, queries


def pool(examples: list[Example]) -> tuple[list[str], list[Query]]:
    paragraphs: dict[str, str] = {}
    for example in examples:
        context = example.context
        for title, sentences in zip(context.title, context.sentences, strict=True):
            text = f"{title}\n{''.join(sentences)}"
            if paragraphs.setdefault(title, text) != text:
                raise ValueError(f"Inconsistent passages for {title}")

    positions = {title: index for index, title in enumerate(sorted(paragraphs))}
    return [paragraphs[t] for t in positions], [_query(e, positions) for e in examples]


def _query(example: Example, positions: dict[str, int]) -> Query:
    titles = set(example.supporting_facts.title)
    if len(titles) != 2 or not titles.issubset(example.context.title):
        raise ValueError(f"Expected two supporting paragraphs for {example.id}")
    first, second = sorted(positions[t] for t in titles)
    return Query(example.id, example.type, example.question, (first, second))
