"""Preserve TypeScript experiment metadata through the Python report models."""

import pytest
from pydantic import ValidationError

from evals_py.models import CaseResult, RunConfig


def config(**extra) -> RunConfig:
    return RunConfig(
        provider="openai", chat_model="local", embedding_model="local",
        embedding_dimensions=1536, match_count=8, match_threshold=0.5,
        retrieval_mode="hybrid", rerank_provider="llm", **extra,
    )


def test_preserves_paired_run_metadata():
    fields = {
        "query_transform": "hyde",
        "dataset_sha256": "a" * 64,
        "rerank_model_override": "test-reranker",
    }
    run = config(**fields)
    assert run.model_dump(include=set(fields)) == fields
    assert config().query_transform == "none"
    assert config().dataset_sha256 is None


@pytest.mark.parametrize("invalid", [{"query_transform": "typo"}, {"dataset_sha256": "a"}])
def test_rejects_malformed_experiment_metadata(invalid):
    with pytest.raises(ValidationError):
        config(**invalid)


def test_remembers_failed_transform_without_confusing_it_with_a_failed_case():
    row = {
        "case_id": "sample", "question": "Where?", "has_ground_truth": False,
        "retrieval": {
            "recall_at_5": 0, "recall_at_8": 0, "mrr": 0,
            "hit_rate_at_5": 0, "hit_rate_at_8": 0, "retrieved_chunk_ids": [],
        },
        "generation": {"faithfulness": 0, "answer_relevancy": 0, "answer_text": ""},
        "latency": {"retrieval_ms": 0, "generation_ms": 0, "judge_ms": 0, "total_ms": 0},
    }
    case = CaseResult.model_validate({**row, "transform_status": "error"})
    assert case.transform_status == "error"
    assert case.error is None
    assert CaseResult.model_validate(row).transform_status is None
    with pytest.raises(ValidationError):
        CaseResult.model_validate({**row, "transform_status": "typo"})
