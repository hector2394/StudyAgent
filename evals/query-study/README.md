# Which question should the retriever embed?

Replacing the original question moved individual sources in and out of the
candidate pool. It barely changed the total number of complete pairs.
**Keep the original question as the default.** The most promising result
came from combining two lists. That costs an extra generation, embedding
and search per question.

## Replay the evidence

From the repository root, install the locked packages and run the offline
checks. There is no model download, database or API key on this path.

```bash
npm ci
npm run test -- evals/__tests__/query-study.test.ts evals/__tests__/query-fusion.test.ts
```

The [input comparison](../__tests__/query-study.test.ts) checks the direct
ranks against a digest of the published baseline and replays every paired
change. The [fusion test](../__tests__/query-fusion.test.ts) rebuilds the
ordering from both lists and checks that the two samples have distinct
question IDs. Both [rankings.json](rankings.json) and
[confirmation.json](confirmation.json) put one record per line inside a
JSON array.

## Replacing the query

A reranker can put both supporting paragraphs in the first five only when
both reach it. The primary metric counts questions with **both supports
in the first 24**. Each column below has the same 256 questions. Gains and
losses refer to changes from direct search on the same question.

| Dense input | Both at 24 | Gained | Lost | Difference in percentage points, paired 95% interval |
| --- | ---: | ---: | ---: | ---: |
| Original | 197 | — | — | — |
| Rewrite | 198 | 2 | 1 | +0.4 [−0.8, +1.6] |
| Hypothetical passage (HyDE) | 195 | 13 | 15 | −0.8 [−5.1, +3.1] |

HyDE supplied both sources for 13 of the original 59 misses. It also
displaced a required source in 15 of the 197 original hits. For example,
in [one gain](rankings.json#L12), paragraph 170 entered at rank 13 while
679 stayed first. In [one loss](rankings.json#L24), paragraph 1683 fell
from third to outside the pool while 677 stayed first.

| Search at five | Original | Rewrite | HyDE |
| --- | ---: | ---: | ---: |
| Vector with the 0.5 cutoff | 62 | 58 | 59 |
| Vector without a cutoff | 121 | 121 | 118 |
| Cross-encoder on 24 candidates | 160 | 162 | 157 |

After reranking, rewriting gained three complete pairs and lost one
(+0.8 percentage points, paired 95% interval −0.8 to +2.3). HyDE gained
11 and lost 14 (−1.2 points, −5.1 to +2.7). Neither comparison shows a
clear benefit from replacing the original question.

## Combining two lists

The gains and losses suggested a second experiment. Keep the
original question and use the hypothetical passage for a second search.
Rank each paragraph by the sum of `1 / (60 + rank)` over the lists where
it appears. Ranks start at one. Break ties by the original position, then
paragraph ID. Pass only the top 24 to the reranker.

On these same questions, the uncapped union covered both sources **211**
times. It contained between 24 and 46 paragraphs per question, with a
median of 31. Capping the fused list at 24 kept **208** complete pairs,
gaining 12 and losing one against the original. This was an exploratory
result on the sample that suggested the rule.

### Check on 256 new questions

The [confirmation](confirm.py) applies the rule without tuning. It uses
the next 256 validation IDs in SHA-256 order with their own pool of 2,541
paragraphs. Neither IDs nor question texts repeat across samples. The two
pools share 17 titles. Paragraph indices are local to each pool.

| Both required paragraphs | Direct | Fused | Gained | Lost | Difference in points, paired 95% interval |
| --- | ---: | ---: | ---: | ---: | ---: |
| First 24 candidates | 211 | 216 | 6 | 1 | +2.0 [0.0, +3.9] |
| First five after reranking | 176 | 179 | 3 | 0 | +1.2 [0.0, +2.7] |

HyDE changed 255 inputs. One invalid response fell back to the original
question. Fusion recovered both supports in six queries at a cost of
losing one. After reranking there were only three changed outcomes, all
gains. Both intervals include zero. The [first gain](confirmation.json#L3)
and [only loss](confirmation.json#L212) in the candidate pool show why
checking the entire list matters even when its size is unchanged.

The fixed budget applies to the reranker. The extra retrieval and generation
are real costs. No fusion mode is enabled in the application.

## What changed

Only the dense input varies. The direct input is the original question.
A rewrite asks for one search query. HyDE asks for a hypothetical passage
of at most 50 words. A hypothetical passage can be false. It is never a
source. The [prompt builder](../../lib/ai/prompts.ts) sees just the question,
without reference answers, retrieved context or labels.

The [local generator](generate.ts) makes one greedy request per question
and variant to an offline Qwen3 model. Both use a 128-token cap, temperature
zero and seed 2394. A valid reply must be a nonempty single line of at
most 600 characters and reach a normal stop. The validator rejects control
characters and common structured-output prefixes. It cannot verify meaning
or enforce a word count. The rewrite matched the original **138** times
and changed it **118** times. HyDE changed **255** questions. One response
failed validation and used the original. Every mode retains all 256 cases.
A transport failure stops this reference rebuild.

The [search driver](rebuild.py) reuses the [frozen HotpotQA experiment](https://github.com/hector2394/StudyAgent/blob/f43ab36820e46a4a4fe621ef14d86509d89458bb/evals/public/README.md)
and checks the original order for every development question. It pools 2,544
English paragraphs from 256 of 7,405 validation questions. Each has two
labelled supporting titles. Local all-MiniLM-L6-v2 encodes the passages and
all three inputs. Exact pgvector search uses StudyAgent's migrations in an
isolated PostgreSQL container. The experimental pool consists of the first
24 paragraphs without a similarity cutoff. For the cutoff check the RPC
returns up to eight rows above 0.5. MS MARCO MiniLM reranks each pool
against the **original question**. The unchanged direct pool uses its
published cross-encoder order.

The intervals resample paired hit differences across questions 10,000
times with replacement, seed 2394, trimming 2.5% at each end. They describe
this particular corpus, generation and model combination. They omit
sampling variation across model runs, dependence from shared paragraphs
and adjustments for comparing multiple variants. The experiment measures
neither answer quality nor latency or monetary cost in the deployed app.
It cannot establish that the same behavior holds for Spanish PDFs or
production embeddings.

## Run on your own labelled documents

The [TypeScript evaluation harness](../README.md) reads
`EVAL_QUERY_TRANSFORM=none|rewrite|hyde` on the server. Missing and unknown
values select `none`. Chat, MCP and the Python answer pipeline are unchanged.
Active modes make one extra request to the configured chat provider per
eligible question. Normal provider costs apply. Errors, a timeout after
45 seconds and invalid replies fall back to the original question. This time
is part of retrieval latency. Keyword matching, reranking and answering
still use the original question. Generated text never becomes evidence.
Reports retain the original question and a transform status. Keep private datasets and reports out of Git.

With a populated dataset and configured server, run each mode from the same
revision on a fixed index. Pass the resulting paths to the comparison command.

```bash
EVAL_QUERY_TRANSFORM=none npm run eval
EVAL_QUERY_TRANSFORM=rewrite npm run eval
EVAL_QUERY_TRANSFORM=hyde npm run eval
npm run eval:compare -- "$DIRECT_REPORT" "$REWRITE_REPORT"
npm run eval:compare -- "$DIRECT_REPORT" "$HYDE_REPORT"
```

Set the three report variables to the paths printed by the corresponding
runs. The comparison prints one JSON line per case with both statuses and
changes in recall@5, MRR and judged faithfulness. Unlabelled retrieval
deltas are null. The comparator rejects incomplete cases, changed settings
or a changed digest of the parsed dataset, including label and document
IDs in order. The digest cannot detect edits to the underlying index.

## Rebuild with local models

The following path uses public inputs only. Install Node 22, Python 3.12,
uv, Docker and the pinned model server. Run `npm ci` at this checkout.
The reference run used [llama.cpp b13735](https://github.com/ggml-org/llama.cpp/releases/tag/b13735)
with Vulkan on an RTX 4060 Ti, Node 22.23.1 and the
[Qwen3-4B-Instruct-2507 Q4_K_M weights](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf)
([original model](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507)).
Download the GGUF separately and verify SHA-256
`3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`.
Use a dedicated local server. In one terminal run the following command
from the directory containing the model, with `llama-server` on PATH.

```bash
llama-server -m Qwen3-4B-Instruct-2507-Q4_K_M.gguf --alias studyagent-eval --offline --host 127.0.0.1 --port 31732 --parallel 1 --ctx-size 4096 --threads 4 --gpu-layers 20 --jinja --no-webui --no-slots --cache-ram 0
```

In a second terminal, start at this repository's root. The separate worktree
supplies the pinned Python search code, dependency lock, migrations and
reference order. Git must have the [benchmark commit](https://github.com/hector2394/StudyAgent/commit/f43ab36820e46a4a4fe621ef14d86509d89458bb)
locally. The first run downloads the public validation split, two ONNX
models and the pinned pgvector image.

```bash
git fetch origin f43ab36820e46a4a4fe621ef14d86509d89458bb
git worktree add --detach ../studyagent-search f43ab36820e46a4a4fe621ef14d86509d89458bb
driver="$PWD/evals/query-study/rebuild.py"
cd ../studyagent-search/evals-py
uv run --python 3.12 --frozen --with onnxruntime==1.22.1 --with tokenizers==0.21.4 python -u "$driver"
uv run --python 3.12 --frozen --with onnxruntime==1.22.1 --with tokenizers==0.21.4 python -u "$(dirname "$driver")/confirm.py"
```

Stop the local server after the run. The ignored `evals/results/query-study/`
directory in the original checkout contains the generated inputs and
rebuilt rankings. Each script checks the ranks and recorded input digests
and exits with an error on drift. Hardware and model-server builds can change
greedy decoding. Only digests, statuses, public IDs, labels, ranks, cutoff
counts and paired changes are versioned.

## Attribution

The [HotpotQA annotations](https://github.com/hotpotqa/hotpot#license)
are from [Yang et al. (2018)](https://aclanthology.org/D18-1259/).
The public IDs, transformed supporting labels and derived rankings in
`rankings.json` and `confirmation.json` are distributed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The repository's MIT license applies to the code.
