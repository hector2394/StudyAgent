"""Check both retrieval RPCs and document scope with tiny deterministic vectors."""

import numpy as np

from evals_py.public.inputs import Query
from evals_py.public.search import search


def main() -> None:
    passages = ["Aurora", "Boreal", "Cedar"]
    query = Query("scope", "comparison", "Boreal", (0, 1))
    # Order by cosine is 0, 1, 2. Only 0 clears the cutoff. Only 1 matches the keyword.
    vectors = np.zeros((4, 384), dtype=np.float32)
    vectors[:, :2] = [[0.8, 0.6], [0.2, 1], [-1, 0], [1, 0]]
    (result,) = search(passages, [query], vectors)
    if result.vector != [0] or result.unfiltered != [0, 1, 2] or result.hybrid != [1, 0, 2]:
        raise RuntimeError(f"Unexpected scope, cutoff or fusion order: {result}")
    print("Both RPCs excluded the two exact matches outside the selected document.")


if __name__ == "__main__":
    main()
