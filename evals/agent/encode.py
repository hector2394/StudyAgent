"""Embed one local SDK batch with the pinned public benchmark encoder."""

import json
import sys
from pathlib import Path

import numpy as np
from pydantic import TypeAdapter

from evals_py.public.inference import Model, embed
from evals_py.public.inputs import ARTIFACTS


def main() -> None:
    texts = TypeAdapter(list[str]).validate_json(sys.stdin.buffer.read())
    if not 1 <= len(texts) <= 100:
        raise ValueError("Invalid batch size")
    directory = Path("evals/results/agent")
    for name in ("encoder.onnx", "encoder.json"):
        ARTIFACTS[name].verify((directory / name).read_bytes())
    vectors = embed(Model(directory, "encoder"), texts)
    json.dump(np.pad(vectors, ((0, 0), (0, 1152))).tolist(), sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
