# When both sources are present, does the answer cite them?

Reranking brought both labelled paragraphs into the top five for 39 more
questions on balance. With numeric citations enforced, it produced one
more exact answer citing the right pair. What happened to the rest?

The [retrieval study](https://github.com/hector2394/StudyAgent/blob/f43ab36820e46a4a4fe621ef14d86509d89458bb/evals/public/README.md)
fixed a sample of 256 of the 7,405 HotpotQA distractor validation questions.
Vector search alone found both paragraphs in its top five for **121**.
After reranking the same candidates, **160** had both. This comparison
takes those ranked lists as given and measures the answers they produced.

## Replay in a clean checkout

From the repository root, run the following command with Python 3.11 or
later. It reads [one row per question](comparison.json) and uses only the
standard library. It makes no requests.

```bash
python evals/answers/replay.py
```

[Independent tests](../__tests__/answer-pairs.test.ts) in TypeScript check
the frozen questions, rankings and labels, reconstruct the first run before
either follow-up and recompute the paired counts. The
[parser tests](../__tests__/answer-scoring.test.ts) include abstentions,
truncation, repeated citations and out-of-range numbers.

```bash
npm ci
npm run test -- evals/__tests__/answer-pairs.test.ts evals/__tests__/answer-scoring.test.ts
```

## What counts as a hit?

Take the same 24 unfiltered vector candidates for each question. Supply the
first five in vector order, then compare with the first five after local
cross-encoder reranking. Each request gets the five full paragraphs in
rank order, numbered 1 to 5. The retrieval step never sees the output
format instructions.

The [evaluation prompt](../../lib/ai/prompts.ts) wraps the original
English question and a request for a short answer in StudyAgent's
Spanish `buildRagPrompt`. It keeps the original `Fuente` labels. The output must be JSON with an answer string and a list
of distinct source numbers. An empty string with an empty list means the
model abstained. The prompt does not reveal the number of gold paragraphs.

A **joint match** requires both of the following.

1. The short answer matches the single reference after lowercasing,
   removing ASCII punctuation and the English articles a, an and the,
   and collapsing whitespace.
2. The cited positions point to both labelled paragraphs and no others.

A malformed reply, abstention or missing citation gets no joint credit.
All 256 questions stay in each denominator. This uses the
[HotpotQA answer normalization](https://github.com/hotpotqa/hotpot/blob/master/hotpot_evaluate_v1.py).
Citation scoring is at the paragraph level. The official supporting-fact
metric uses sentences.

## Three ways to handle citation numbers

The first run used unconstrained decoding and required integer citations.
After reranking it passed 9 times. Allowing two text formats for the
same source positions recovered 30 more matches without generating a
single new answer.

All 267 rejected responses contained citation strings. In 262 replies
the model used digits such as `"2"`. In the other five it wrote
`"Fuente 2"` or another numbered label. Both forms pointed to real
positions. The problem was easy to miss because every reply was valid
JSON.

- **Strict** is the original run. Only integer positions count.
- **Text allowed** is a post hoc sensitivity check. It rescores those
  exact replies, accepting the two observed spellings for positions 1
  through 5. All other checks stay the same.
- **Constrained** uses a second set of 512 generations. The only request
  change is a [JSON schema](https://github.com/ggml-org/llama.cpp/blob/b13735/tools/server/README.md)
  requiring integer positions. The strict parser scores those replies.
  Constraining the decoder can change the answer itself.

Each entry below gives the count for **vector order → reranked order**
on the same 256 questions. No outputs were dropped.

| Protocol | Invalid replies | Abstentions | Exact answers | Exact citation sets | Joint matches |
| --- | ---: | ---: | ---: | ---: | ---: |
| Strict | 130 → 137 | 68 → 45 | 17 → 21 | 13 → 12 | 10 → 9 |
| Text allowed | 0 → 0 | 68 → 45 | 80 → 89 | 51 → 58 | 37 → 39 |
| Constrained | 0 → 0 | 68 → 45 | 80 → 89 | 54 → 60 | 36 → 37 |

| Paired outcome | Gained | Lost | Change in percentage points, 95% interval |
| --- | ---: | ---: | ---: |
| Both paragraphs available | 46 | 7 | +15.2 [+10.2, +20.7] |
| Strict joint match | 5 | 6 | −0.4 [−2.7, +2.0] |
| Text allowed joint match | 18 | 16 | +0.8 [−3.5, +5.1] |
| Constrained joint match | 18 | 17 | +0.4 [−3.9, +5.1] |

### Where the extra evidence went

Reranking brought both supporting paragraphs into the top five for 46
questions that lacked at least one in vector order. Under the original
rule just three of those 46 answers matched the reference, and none
also cited the right pair. With text citations allowed, 19 matched and
nine also cited both sources. The constrained run also had 19
exact answers and nine joint matches in this group.

The reranker also lost coverage on seven questions. That cost two joint
matches in each follow-up. Among the 114 with both sources in both
orders, joint matches fell from 35 to 30 with text allowed, and from
34 to 28 with constrained decoding. So the net gain was two with text
allowed and one with constrained decoding.

Changing the decoder preserved every normalized answer digest relative
to the text rule. The cited sets changed in 38 vector-order cases and
21 reranked cases. Inspect [a reranking gain](comparison.json#L37) and
[a loss](comparison.json#L45) under the text rule. Map each cited position
back to a paragraph ID in `ids` and compare the resulting set with `gold`.

The intervals resample paired differences by question 10,000 times
with seed 2394. They omit variation across decodes, shared evidence and
multiple comparisons. Both follow-ups were chosen after inspecting the
initial results. This is one local model, one public English sample,
one answer format and one generation per condition. A valid paraphrase
can fail exact match. Matching the two titles cannot establish that the
model relied on either paragraph. This study does not run the chat
agent or measure answer quality on private PDFs.

## Rebuild from the published rankings

The [driver](rebuild.py) checks the retrieval artifact and reloads the
public validation split. It sends only a question and five passages per
request to the [local generator](generate.ts). It reads the reference
answers separately. The order alternates by question so each ranking
goes first 128 times. The recorded runs used greedy decoding, seed 2394,
a 128-token cap and one completion per request. Both conditions ran in
the same question order, with a server restart before the constrained
run. The driver accepts the same local server for both runs.

Use Node 22, Python 3.12, uv and a dedicated loopback model server. The
recorded runs used Node 22.23.1, [llama.cpp b13735](https://github.com/ggml-org/llama.cpp/releases/tag/b13735),
Vulkan on an RTX 4060 Ti and
[Qwen3-4B-Instruct-2507 Q4_K_M](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf).
Download the model separately and verify SHA-256
`3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`.
In the model directory, with `llama-server` on PATH, run the following.

```bash
llama-server -m Qwen3-4B-Instruct-2507-Q4_K_M.gguf --alias studyagent-eval --offline --host 127.0.0.1 --port 31732 --parallel 1 --ctx-size 8192 --threads 4 --gpu-layers 20 --jinja --no-webui --no-slots --cache-ram 0
```

In another terminal, start at the repository root. The detached checkout
supplies the pinned rankings, public data loader and Python lock. The
first run downloads the public validation split.

```bash
npm ci
git fetch origin f43ab36820e46a4a4fe621ef14d86509d89458bb
git worktree add --detach ../studyagent-answer-inputs f43ab36820e46a4a4fe621ef14d86509d89458bb
driver="$PWD/evals/answers/rebuild.py"
cd ../studyagent-answer-inputs/evals-py
uv run --python 3.12 --frozen python -u "$driver"
```

A fresh run makes 1,024 requests to loopback. Stop the server afterwards.
The ignored directory `evals/results/answers/` in the original checkout
holds the raw replies. An interrupted run resumes from the local cache.
Each entry must match the request digest. The digest cannot detect a
change in the weights behind the alias. Use a fresh checkout for a new
model or a fresh run. The final comparison fails on drift and leaves
`evals/results/answers/comparison.json` for inspection. Different inference
builds or hardware can change even greedy output.

Only public IDs, derived labels, positions, statuses, short citation
forms and digests are versioned. The digest of a short answer is for
reproducibility. It offers no privacy protection for sensitive inputs.

## Attribution

[HotpotQA](https://github.com/hotpotqa/hotpot#license) is from
[Yang et al. (2018)](https://aclanthology.org/D18-1259/). The public
question IDs, transformed labels, rankings and derived results in
`comparison.json` are distributed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The code uses the repository's MIT license.
