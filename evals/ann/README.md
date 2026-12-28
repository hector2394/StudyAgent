# When an eight-result search examines nearly 20,000 rows

On [line 124 of the first recording](graph-1.jsonl#L124), exactly two
eligible paragraphs cleared StudyAgent's cosine cutoff. Both were
labeled sources. The HNSW index found one. With strict iterative scanning,
the scan filter rejected **19,844** rows and the query still returned
just one source.

Two changes had different effects. Moving the similarity check after
the limit made strict scans much cheaper on this workload. Widening
the initial search from 40 to 100 recovered the missing source.

First check the plan. At PostgreSQL's default random page cost,
**none** of the 256 questions used HNSW in any of the three rebuilds.
PostgreSQL scanned the one-book table sequentially. With eight books
it picked the document index for one selected book and the user index
for four. All three plans recovered every exact neighbor.

## When PostgreSQL chose HNSW

Lowering `random_page_cost` from 4 to 1.1 changed the four-book plan.
The table still held 20,352 rows, of which 10,176 belonged to the
signed-in user. `match_chunks` requested up to eight results above
0.5 cosine similarity. The exact control returned **693** across 256
questions.

Counts were identical across three fresh index builds. Timings are
milliseconds per inner SQL statement, in build order.

| Search at cost 1.1 | Neighbors recovered out of 693 | Both sources out of 256 | Median ms | p95 ms |
|---|---:|---:|---|---|
| Sequential control | 693 | 68 | 43.18 / 38.02 / 35.58 | 54.36 / 48.88 / 42.70 |
| HNSW, breadth 40 | 689 | 66 | 2.14 / 1.77 / 1.99 | 3.02 / 2.61 / 2.98 |
| HNSW, breadth 40, strict iteration | 689 | 66 | 239.18 / 208.65 / 203.18 | 294.95 / 248.99 / 254.48 |
| HNSW, breadth 40, cutoff after limit | 689 | 66 | 1.49 / 1.54 / 1.40 | 2.24 / 2.32 / 2.20 |
| HNSW, breadth 40, strict iteration and cutoff after limit | 689 | 66 | 1.43 / 1.55 / 1.75 | 2.49 / 2.29 / 2.60 |
| HNSW, breadth 100 | 693 | 68 | 4.66 / 3.98 / 3.67 | 6.24 / 5.61 / 5.04 |

### Why a short list took longer

On **234 of 256** questions fewer than eight eligible paragraphs
in the entire corpus cleared the cutoff. With the original SQL,
strict iteration could keep scanning in search of an eighth match.
On those short lists the median scan filter rejected about **19,891**
rows with strict iteration and **38** with iteration off. Both returned
the same rankings on all 768 paired searches.

Following [pgvector's distance filter guidance](https://github.com/pgvector/pgvector/tree/v0.8.1#iterative-index-scans),
the [trial query](cutoff.sql) first materializes the eight nearest
candidates it can find **within the user and document filters**. Then
it applies the similarity cutoff. This bounds the number of distance
checks at the last step. The index may still need to search widely
to find eligible candidates.

Moving the cutoff preserved the rankings on all 768 strict HNSW pairs.
On the short lists, the median number removed by the inner filter fell
to four. The outer cutoff then rejected 1,359 candidates across all
256 searches in each build. At cost 4, both SQL forms used the user
index and the same change gave no consistent timing advantage.

### Which searches recovered missing evidence?

On [line 153](graph-2.jsonl#L153) both breadth-40 settings skipped
the closest paragraph. Once a farther result has been emitted, the
[pgvector 0.8.1 strict scan](https://github.com/pgvector/pgvector/blob/v0.8.1/src/hnswscan.c#L278-L284)
cannot insert a closer one ahead of it. The plans do not tell us
whether the graph traversal ever reached that particular paragraph.

Breadth 100 recovered 12 additional neighbors across 2,079 opportunities
with no losses. The paired change in neighbor recall was **+0.58 percentage
points** (95% interval **+0.13 to +1.20**). This was the same four
questions on each build. One regained a paragraph
[neither label calls for](graph-3.jsonl#L14). Perfect neighbor recall
still left both sources in the results for only 68 of 256 questions.

Check the actual scan, how many neighbors qualify and the cost of
returning a short list before tuning HNSW. These warm, instrumented
lookups on one machine do not estimate production chat latency.
The application defaults and migrations are unchanged.

## Replay the scores

From the repository root, install the locked evaluation environment.
Scoring uses the [first](graph-1.jsonl), [second](graph-2.jsonl)
and [third](graph-3.jsonl) recordings. The test compares the result with the
[summary](summary.json). No inference, Docker or credentials are needed.

```bash
cd evals-py
uv sync --frozen --python 3.12
uv run --frozen python -m evals_py.ann
uv run --frozen pytest -q tests/test_ann.py
```

## What the planner saw

The [earlier exact retrieval study](https://github.com/hector2394/StudyAgent/tree/f43ab36820e46a4a4fe621ef14d86509d89458bb/evals/public)
orders 7,405 HotpotQA validation IDs by SHA-256 and takes the first
256. We keep its questions, pairs of supporting titles and 2,544
paragraphs. For the other seven documents, [the loader](measure.py)
takes the next 17,808 distinct titles in first occurrence order from
the remaining validation questions. Every document has 2,544 passages.
All labeled passages are in the first one. Other books draw from
different questions. They can still mention the same people or places.

The original input order and batch boundaries stay fixed. A local
[MiniLM encoder](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41)
produces normalized 384-dimensional vectors. [Zero padding](prepare.sql)
preserves cosine similarity in the test table's 1,536 dimensions.
The encoder truncates at 256 tokens. This test measures one English
corpus and one local encoder. It skips PDF extraction, lexical fallback,
reranking and generation.

In each new database the harness loads migrations
[001](../../supabase/migrations/001_initial_schema.sql),
[002](../../supabase/migrations/002_match_chunks.sql) and
[004](../../supabase/migrations/004_match_chunks_hybrid.sql), including
the stored full-text column. It uses a fixed `auth.uid()` and two
synthetic users. The authenticated role sees 2,544 of 2,544 chunks
initially and 10,176 of 20,352 after the other books are inserted.
[Every query](lookup.sql) supplies the owner and selected document
IDs. A returned document outside the selection fails the run.

| Scope in the recording | Total passages | Eligible passages | Selected documents | Random page cost |
|---|---:|---:|---:|---:|
| `single` | 2,544 | 2,544 | 1 | 4 |
| `narrow` | 20,352 | 2,544 | 1 | 4 |
| `broad` | 20,352 | 10,176 | 4 | 4 |
| `low_cost` | 20,352 | 10,176 | 4 | 1.1 |

The broad cases are exploratory. In a preliminary run with migrations
001 and 002, selecting one document never used HNSW. A 24-question
diagnostic with migration 004 identified a plan change when selecting
four documents at the lower cost. The full runs include these questions.
Three preliminary builds with the original cutoff produced the same
strict and default rankings within each build. Breadth 100 recovered
11 additional neighbors across those 2,079 opportunities. The recordings here use three
fresh builds to compare both placements of the cutoff on each graph.
[Random page cost](https://www.postgresql.org/docs/17/runtime-config-query.html#GUC-RANDOM-PAGE-COST)
changes a planner estimate. All runs used the same storage.

## How to read a row

Each recording has one line per question.
`gold` and `ids` are zero-based paragraph positions across the selected
documents in insertion order. `n` is the zero-based question position.
`path` names the actual chunk scan or index. `us` measures microseconds
for the inner statement. `hits` and `reads` count shared buffer accesses.
A shared read can come from the OS cache. `filtered` counts rows removed
by the chunk scan filter across **all** its predicates. For `_after`
rows the separate `cutoff` field counts rejections from the materialized
list of at most eight. Add both to account for both filters.

- `exact` disables index and bitmap scans. The replay requires a sequential
  scan and fixed exact rankings. The live runner also compares each rank
  with exhaustive float64 cosine scores. A difference near rank eight
  can be small enough to warrant checking numerical precision.
- `default` lets PostgreSQL choose a plan at the stated cost with
  `hnsw.ef_search = 40` and iterative scans off.
- `strict` sets only [iterative scanning](https://github.com/pgvector/pgvector/tree/v0.8.1#iterative-index-scans)
  to `strict_order` relative to the same baseline.
- `ef100` increases `ef_search` to 100 with iteration off in
  `low_cost` only. No approximate plan is forced.

Each database gets its own HNSW graph. The runner inserts rows in fixed
order, runs `ANALYZE`, discards cached plans between comparisons and warms
each setting with one full pass. Exact search comes first. The default
and strict order swap on rebuild two. The larger search budget rotates
through all three positions. `broad_after` and `low_cost_after` apply the
alternative cutoff at the two respective costs. The original SQL runs
first on graphs one and three. The alternative runs first on graph two.
Each full pass has 19 combinations and 256 questions per combination.

[Nested plans](ann_plans.py) come from
[auto_explain](https://www.postgresql.org/docs/17/auto-explain.html)
in the disposable server only, with analysis and buffers on and per-node
timing off. Instrumentation, other work on the host, cache pressure and
execution order affect the timings. The p95 is the nearest-rank 95th percentile
of 256 single-client lookups. Network, embedding and app time are excluded.

[The scorer](../../evals-py/evals_py/ann.py) divides the total overlap
with the exact top eight by the number of eligible exact neighbors at
that cutoff. Short lists can be correct. It tracks new empty lists,
missing neighbors, different sets and retrieval of both supporting
paragraphs separately. Each comparison resamples 256 questions with
replacement 10,000 times (seed 2394), retaining all three paired rebuilds
for a question. The 95% interval trims 2.5% from each end of the
percentage-point changes. It describes variation across these questions
conditional on these graphs. It excludes new corpora, shared passage
effects and other hardware.

## Repeat the measurement

Use a fresh checkout with Git, uv and Docker. From the repository root
in Bash, fetch the exact [input loader and checksums](https://github.com/hector2394/StudyAgent/blob/f43ab36820e46a4a4fe621ef14d86509d89458bb/evals-py/evals_py/public/inputs.py).
Use a new sibling path and an empty `evals/results/ann` directory.
The live run downloads the public validation split, encoder and database
image. No model API key or Supabase project is needed.

```bash
ref=f43ab36820e46a4a4fe621ef14d86509d89458bb
git fetch origin "$ref"
git worktree add --detach ../studyagent-ann-inputs "$ref"

PYTHONPATH="$PWD/../studyagent-ann-inputs/evals-py" \
  uv run --no-project --python 3.12.13 \
    --with numpy==2.2.6 --with pyarrow==20.0.0 --with pydantic==2.11.7 \
    --with onnxruntime==1.22.1 --with tokenizers==0.21.4 \
    python evals/ann/measure.py

cd evals-py
uv sync --frozen --python 3.12
uv run --frozen python -m evals_py.ann ../evals/results/ann
```

The reference machine used an Intel Core i5-13400, four ONNX Runtime
threads and batches of 16. Docker ran PostgreSQL 17.8 with pgvector 0.8.1
under WSL2. Each container had a two-CPU quota, 3 GiB of memory, no
network and no published ports. The [image digest](https://github.com/hector2394/StudyAgent/blob/f43ab36820e46a4a4fe621ef14d86509d89458bb/evals-py/evals_py/public/search.py#L15)
pins the database. Python passed the input to Linux Docker through WSL.
The reference run cached the embeddings. Rebuilds can change approximate
rankings, plans, counters and timings. Only replay of the checked-in
records should match the summary byte for byte.

## Attribution

The [HotpotQA dataset](https://github.com/hotpotqa/hotpot#license) is by
[Yang et al. (2018)](https://aclanthology.org/D18-1259/). The
[validation split](https://huggingface.co/datasets/hotpotqa/hotpot_qa/tree/1908d6afbbead072334abe2965f91bd2709910ab)
uses Wikipedia passages. This directory publishes the sampled IDs,
transformed supporting labels, rankings and plan counts. The three
`graph-*.jsonl` files and `summary.json` are distributed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The benchmark code uses the repository's MIT license. Keep the passage
text, model weights and raw SQL plans in local storage.
