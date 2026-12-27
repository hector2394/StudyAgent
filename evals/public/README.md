# Finding both supporting paragraphs

A first hit can hide a missing source. After reranking, **254 of 256**
questions had at least one supporting paragraph in the first five results.
Only **160** had both. Every question in this sample has two distinct
supporting titles.

This experiment runs StudyAgent's PostgreSQL retrieval functions on a
shared set of **2,544 English paragraphs**. The models run locally.
It measures evidence retrieval. It skips PDF ingestion, approximate index
search, answer generation and agent tool choices.

## Results

All rows use the same 256 HotpotQA validation questions. Empty lists count
as misses. The primary metric is the fraction with both supports at five.
Recall credits a single support with 0.5. MRR uses only the first relevant
rank through eight, with zero for a miss.

| Search | Any at 5 | Both at 5 | Both, 95% interval | Recall@5 | MRR@8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Vector, similarity > 0.5 | 205 | 62 | 24.2% [19.1, 29.3] | 0.521 | 0.734 |
| Vector, no cutoff | 244 | 121 | 47.3% [41.0, 53.1] | 0.713 | 0.846 |
| Hybrid, no cutoff | 244 | 116 | 45.3% [39.5, 51.2] | 0.703 | 0.831 |
| Local reranker on 24 vector candidates | 254 | 160 | 62.5% [56.6, 68.4] | 0.809 | 0.938 |

The vector cutoff left 36 queries with **no** results. The hybrid function
doesn't apply that cutoff. Comparing hybrid directly with the first row
would give keyword search credit for removing it.

| Paired change in both at 5 | Gains | Losses | Percentage points, 95% interval |
| --- | ---: | ---: | ---: |
| Remove cutoff from vector search | 59 | 0 | +23.0 [+18.0, +28.5] |
| Hybrid vs. unfiltered vector | 1 | 6 | −2.0 [−3.9, 0.0] |
| Rerank vs. same unfiltered vector pool | 46 | 7 | +15.2 [+10.2, +20.7] |

Hybrid changed the first five ranks on 25 questions. Both-source coverage
moved from 76 to 77 on 199 bridge questions and from 45 to 39 on 57
comparison questions. The sample gives little reason to switch the default.

**Where to look next.** Of the 96 questions still missing a source after
reranking, 59 lacked at least one support in the 24 candidates. Only the
remaining 37 can be fixed by changing their order. A larger pool could
help, at the cost of more cross-encoder evaluations.

### Inspect a decision

The [JSONL](rankings.jsonl) stores one question per line with its type,
two gold paragraph IDs and each ranking in order. IDs start at zero.
Reported ranks start at one.

- [Gain, line 1](rankings.jsonl#L1). The 1992–93 Charlotte Hornets season
  moves from eighth to first. Muggsy Bogues moves from fourth to third.
- [Loss, line 54](rankings.jsonl#L54). Dominique Wilkins stays first.
  The Atlanta Hawks season moves from fifth to sixth. MRR stays at 1
  even though the second source falls out of the top five.
- [Candidate miss, line 2](rankings.jsonl#L2). The query has a Dow
  Chemical Company hit. The Enlist Weed Control System paragraph is
  absent from all 24 candidates.

## Replay the scores

After installing dependencies, both checks work offline. Neither reads a
private Supabase dataset or requires API keys.

```bash
# From the repository root
npm ci
npm run test -- evals/__tests__/public.test.ts

cd evals-py
uv sync --frozen --python 3.12
uv run --frozen python -m evals_py.public.report
uv run --frozen pytest -q tests/test_public.py
```

[Vitest](../__tests__/public.test.ts) calls the TypeScript metrics.
[Pytest](../../evals-py/tests/test_public.py) recomputes the complete
[summary](summary.json), including the intervals and SHA-256 of the saved
rankings. CI also runs a [small SQL test](../../evals-py/evals_py/public/smoke.py)
with exact matches from another owner and an unselected document.

## Rebuild the rankings

Use Docker with Linux containers, Python 3.12 and uv, from `evals-py/`.
The first run downloads about 200 MiB of checksummed dataset and model
files, plus the container image and Python packages. Allow time for 2,800
embeddings and 6,144 query–paragraph scores on CPU.

```bash
uv run --frozen python -m evals_py.public.smoke
uv run --python 3.12 --frozen --with onnxruntime==1.22.1 --with tokenizers==0.21.4 python -u -m evals_py.public.benchmark
```

The [runner](../../evals-py/evals_py/public/benchmark.py) caches inputs in
`evals/results/public/`, writes `evals/results/public.jsonl` and checks
every row against the reference. It exits with an error on drift and
leaves the local file for comparison. Numerical differences or a tie at
the SQL limit can change a ranking. Check which IDs moved before
interpreting the aggregate.

## What stays fixed

1. **Sample.** Sort the 7,405 validation IDs in the HotpotQA distractor
   split by SHA-256 of the UTF-8 ID. Take the first 256, with no filtering
   by answer or model output. Each title and its concatenated sentences
   form one passage. Pool all contexts across questions, collapse identical
   titles and fail on conflicting text. IDs follow Unicode title order.
   Labels are the distinct supporting titles, independent of sentence count.
2. **Embeddings.** [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)
   uses masked mean pooling and L2 normalization. Right-padding 384 values
   with zeros preserves cosine distance in the 1,536-dimensional test table.
   The app's embedding model and database are untouched. A cutoff calibrated
   for another embedding model need not transfer.
3. **SQL.** [The sandbox](../../evals-py/evals_py/public/search.py) runs
   migrations 001, 002 and 004 in a disposable, network-isolated container
   with a fixed auth identity. [Queries](../../evals-py/evals_py/public/retrieve.sql)
   use the authenticated role and exact scans. Vector search returns
   up to eight rows above 0.5 or 24 at a threshold of −2. Hybrid combines
   up to 32 vector and 32 PostgreSQL full-text matches using reciprocal
   rank fusion with k = 60. The keyword arm uses `websearch_to_tsquery`
   with `simple` and `ts_rank_cd`. Ties among the eight hybrid results
   break by paragraph ID.
4. **Reranking.** [MS MARCO MiniLM](https://huggingface.co/cross-encoder/ms-marco-MiniLM-L6-v2)
   scores the 24 unfiltered candidates for each question. Keep the top
   eight by descending logit, preserving vector order for ties. Both
   models truncate at 256 tokens, including special tokens and, for the
   reranker, the question. See [model revisions and digests](../../evals-py/evals_py/public/inputs.py).
5. **Uncertainty.** [The scorer](../../evals-py/evals_py/public/report.py)
   draws 10,000 bootstrap samples of 256 questions with replacement
   (seed 2394). It resamples within-question differences for each
   contrast and trims 2.5% at each end. These descriptive intervals
   keep the corpus and models fixed. They omit retraining variance,
   dependence between questions sharing passages and selection of other
   corpora. They do not predict performance on Spanish student PDFs.

The reference run used Python 3.12.13 and ONNX Runtime 1.22.1 with four
CPU threads and embedding batches of 16 on an Intel Core i5-13400.
The database ran PostgreSQL 17.8 and pgvector 0.8.1. The image digest is in
[`search.py`](../../evals-py/evals_py/public/search.py). The two model
snapshots carry Apache-2.0 licenses. No model weights are checked in.

## Attribution

The [HotpotQA dataset](https://github.com/hotpotqa/hotpot#license) is by
[Yang et al. (2018)](https://aclanthology.org/D18-1259/). This experiment
uses the [Hugging Face release](https://huggingface.co/datasets/hotpotqa/hotpot_qa/tree/1908d6afbbead072334abe2965f91bd2709910ab)
of the Wikipedia-based dataset. The sample, title indices and supporting
labels are transformations of the original annotations. The files
`rankings.jsonl` and `summary.json` in this directory are distributed
under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The repository's MIT license covers the benchmark code. The passage
text stays in the local download cache.
