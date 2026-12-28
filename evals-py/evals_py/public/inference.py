"""CPU inference for the frozen reference models, isolated from the app."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from onnxruntime import InferenceSession, SessionOptions
from tokenizers import Tokenizer

BATCH_SIZE = 16
TOKEN_LIMIT = 256
THREADS = 4


class Model:
    def __init__(self, directory: Path, name: str) -> None:
        options = SessionOptions()
        options.intra_op_num_threads = THREADS
        self.session = InferenceSession(
            str(directory / f"{name}.onnx"), options, providers=["CPUExecutionProvider"]
        )
        self.tokenizer = Tokenizer.from_file(str(directory / f"{name}.json"))
        self.tokenizer.enable_truncation(max_length=TOKEN_LIMIT)
        self.tokenizer.enable_padding()

    def predict(self, texts: list[str] | list[tuple[str, str]]) -> NDArray[np.float32]:
        tokens = self.tokenizer.encode_batch(texts)
        mask = np.array([t.attention_mask for t in tokens], dtype=np.int64)
        inputs = {
            "input_ids": np.array([t.ids for t in tokens], dtype=np.int64),
            "attention_mask": mask,
            "token_type_ids": np.array([t.type_ids for t in tokens], dtype=np.int64),
        }
        output = self.session.run(None, inputs)[0]
        if output.ndim == 2:
            return output[:, 0]
        weights = mask[:, :, None].astype(np.float32)
        pooled = (output * weights).sum(axis=1) / weights.sum(axis=1)
        return pooled / np.linalg.norm(pooled, axis=1, keepdims=True)


def embed(model: Model, texts: list[str]) -> NDArray[np.float32]:
    batches = [model.predict(texts[i : i + BATCH_SIZE]) for i in range(0, len(texts), BATCH_SIZE)]
    vectors = np.concatenate(batches)
    if vectors.shape != (len(texts), 384) or not np.isfinite(vectors).all():
        raise ValueError("Invalid local embeddings")
    return vectors


def rerank(model: Model, question: str, passages: list[str], candidates: list[int]) -> list[int]:
    scores = model.predict([(question, passages[i]) for i in candidates])
    if len(scores) != len(candidates) or not np.isfinite(scores).all():
        raise ValueError("Invalid cross-encoder scores")
    return [candidates[i] for i in np.argsort(-scores, kind="stable")]
