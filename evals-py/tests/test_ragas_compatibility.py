"""Exercise the installed Ragas API and report columns without provider calls."""

import asyncio
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from evals_py.ragas_eval import RagasSample, RagasScores, _build_metrics, evaluate_samples


@pytest.fixture(autouse=True)
def offline(monkeypatch: pytest.MonkeyPatch):
    # Exercise the default judge independently of the developer's model choices.
    monkeypatch.delenv("OPENAI_CHAT_MODEL", raising=False)
    monkeypatch.delenv("OPENAI_EMBEDDING_MODEL", raising=False)
    monkeypatch.setenv("RAGAS_DO_NOT_TRACK", "true")
    monkeypatch.setenv("LANGCHAIN_TRACING_V2", "false")
    monkeypatch.setenv("LANGSMITH_TRACING", "false")
    monkeypatch.setenv("HF_HUB_OFFLINE", "1")
    monkeypatch.setenv("OPENAI_API_KEY", "offline-test-placeholder")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:9/v1")

    def unexpected_http(*args, **kwargs):
        pytest.fail("The offline Ragas test attempted an HTTP call")

    monkeypatch.setattr(httpx.Client, "send", unexpected_http)
    monkeypatch.setattr(httpx.AsyncClient, "send", unexpected_http)


def test_ragas_preserves_sampling_and_maps_each_metric_to_its_row(monkeypatch: pytest.MonkeyPatch):
    from langchain_core.outputs import Generation, LLMResult
    from langchain_core.prompt_values import StringPromptValue
    from langchain_openai import ChatOpenAI
    from ragas.metrics.base import SingleTurnMetric

    samples = [
        RagasSample("How many rings?", "Three", ["three rings"], "Three"),
        RagasSample("What color?", "Orange", ["a vivid orange"], "Orange"),
    ]
    columns = {
        "faithfulness": (0.1, 0.5),
        "answer_relevancy": (0.2, 0.6),
        "llm_context_precision_with_reference": (0.3, 0.7),
        "context_recall": (0.4, 0.8),
    }

    batches = []

    async def offline_batch(client, prompts, **kwargs):
        # Both requests reach the shared client before it reads the settings.
        await asyncio.sleep(0)
        batches.append((len(prompts), client.temperature))
        return LLMResult(generations=[
            [
                Generation(text="question", generation_info={"finish_reason": "stop"})
                for _ in range(client.n or 1)
            ]
            for _ in prompts
        ])

    async def count_replies(llm):
        prompt = StringPromptValue(text="Sample")
        three, one = await asyncio.gather(
            llm.generate(prompt, n=3, temperature=None),
            llm.generate(prompt, n=1, temperature=None),
        )
        return len(three.generations[0]), len(one.generations[0])

    monkeypatch.setattr(ChatOpenAI, "agenerate_prompt", offline_batch)
    counts = []

    async def fixed_score(metric, sample, *args, **kwargs):
        if metric.name == "answer_relevancy":
            counts.append(await count_replies(metric.llm))
        row = next(i for i, item in enumerate(samples) if item.question == sample.user_input)
        assert sample.response == samples[row].answer
        assert sample.reference == samples[row].reference
        assert sample.retrieved_contexts == samples[row].contexts
        return columns[metric.name][row]

    monkeypatch.setattr(SingleTurnMetric, "single_turn_ascore", fixed_score)
    assert evaluate_samples(samples) == [
        RagasScores(0.1, 0.2, 0.3, 0.4),
        RagasScores(0.5, 0.6, 0.7, 0.8),
    ]
    assert counts == [(3, 1), (3, 1)]
    assert sorted(batches) == [(1, 1e-8), (1, 1e-8), (3, 1e-8), (3, 1e-8)]


@pytest.mark.parametrize(("flagged", "expected"), [(0, 1.0), (1, 1.0), (2, 1.0), (3, 0.0)])
def test_relevance_zeroes_the_score_only_when_all_samples_are_noncommittal(flagged, expected):
    from ragas.dataset_schema import SingleTurnSample

    _, metric, _, _ = _build_metrics()
    question = "How many rings?"
    replies = [
        metric.question_generation.output_model(question=question, noncommittal=int(i < flagged))
        for i in range(3)
    ]
    metric.llm = Mock()
    metric.question_generation = Mock(generate_multiple=AsyncMock(return_value=replies))
    metric.embeddings = Mock()
    metric.embeddings.embed_query.return_value = [1.0, 0.0]
    metric.embeddings.embed_documents.return_value = [[1.0, 0.0]] * 3

    sample = SingleTurnSample(user_input=question, response="Three")
    assert asyncio.run(metric.single_turn_ascore(sample)) == pytest.approx(expected)
    assert metric.question_generation.generate_multiple.await_args.kwargs["n"] == 3
