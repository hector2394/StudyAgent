import json
from hashlib import sha256
from pathlib import Path

import pytest
from pydantic import ValidationError

from evals_py.public.inputs import Artifact, Context, Example, Support, pool
from evals_py.public.report import PUBLIC, Ranking, compare, encode, metrics, paired, read_rankings, summarize


def example(titles: list[str], supports: list[str]) -> Example:
    return Example(
        id="question",
        question="Which two dates?",
        type="comparison",
        context=Context(title=titles, sentences=[[t, " text"] for t in titles]),
        supporting_facts=Support(title=supports),
    )


def ranking(**overrides: object) -> Ranking:
    data = {
        "id": "a" * 24,
        "kind": "bridge",
        "gold": [1, 5],
        "vector": [0, 1],
        "unfiltered": list(range(24)),
        "hybrid": list(range(8)),
        "reranked": [5, 1, 0, 2, 3, 4, 6, 7],
    }
    return Ranking.model_validate({**data, **overrides})


def test_positions_do_not_depend_on_context_order_or_repeated_sentences() -> None:
    docs, questions = pool([example(["C", "B", "A"], ["C", "A", "A"]), example(["A", "C"], ["A", "C"])])
    assert docs == ["A\nA text", "B\nB text", "C\nC text"]
    assert [q.gold for q in questions] == [(0, 2), (0, 2)]


def test_a_different_questions_context_cannot_supply_a_missing_label() -> None:
    with pytest.raises(ValueError, match="two supporting"):
        pool([example(["A", "B"], ["B", "C"]), example(["A", "C"], ["A", "C"])])


def test_same_title_with_different_contents_is_ambiguous() -> None:
    source = example(["A", "B"], ["A", "B"])
    changed = source.model_copy(deep=True)
    changed.context.sentences[0] = ["A newer version"]
    with pytest.raises(ValueError, match="Inconsistent"):
        pool([source, changed])


def test_rejects_modified_download_before_parsing(tmp_path: Path) -> None:
    cached = tmp_path / "input"
    cached.write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="Checksum mismatch"):
        Artifact("unused", sha256(b"expected").hexdigest()).fetch(cached)


@pytest.mark.parametrize(
    "change",
    [
        {"gold": []},
        {"gold": [1, 1]},
        {"vector": [0, 0]},
        {"vector": [1, 0]},
        {"hybrid": [-1, 1, 2, 3, 4, 5, 6, 7]},
        {"unfiltered": list(range(23))},
        {"reranked": [33, 1, 2, 3, 4, 5, 6, 7]},
    ],
)
def test_invalid_rankings_are_not_scored(change: dict[str, list[int]]) -> None:
    with pytest.raises(ValidationError):
        ranking(**change)


def test_duplicate_questions_cannot_change_the_weighting(tmp_path: Path) -> None:
    path = tmp_path / "duplicate.jsonl"
    path.write_text((ranking().model_dump_json() + "\n") * 2)
    with pytest.raises(ValueError, match="Duplicate question"):
        read_rankings(path)


def test_support_at_rank_six_does_not_count_and_empty_results_stay_in_denominator() -> None:
    rows = [ranking(vector=list(range(8))), ranking(vector=[])]
    assert metrics(rows, "vector") == {
        "hits_at_5": 1,
        "both_at_5": 0,
        "recall_at_5": 0.25,
        "mrr_at_8": 0.25,
    }


def test_pairing_preserves_a_gain_a_loss_and_a_tie() -> None:
    rows = [ranking(), ranking(gold=[1, 4]), ranking(gold=[1, 2])]
    comparison = paired(rows, "reranked", "unfiltered")
    assert comparison["gains"] == comparison["losses"] == 1
    assert comparison["delta"] == 0
    assert comparison["low"] < 0 < comparison["high"]
    assert paired(rows, "vector", "vector")["high"] == 0


def test_comparison_detects_rank_drift_even_when_metrics_match() -> None:
    original = ranking()
    changed = ranking(reranked=[5, 1, 0, 2, 3, 4, 7, 6])
    assert metrics([original], "reranked") == metrics([changed], "reranked")
    with pytest.raises(ValueError, match=original.id):
        compare([original], [changed])


def test_reproduce_public_results() -> None:
    expected = json.loads((PUBLIC / "summary.json").read_text(encoding="utf-8"))
    rows = read_rankings(PUBLIC / "rankings.jsonl")
    assert encode(rows) == (PUBLIC / "rankings.jsonl").read_bytes()
    assert summarize(rows) == expected
