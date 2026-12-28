# Does the answer change when the PDF changes?

In [one chat](decisions.jsonl#L2), the model read **68747** for the
calligraphy demonstration at Ribera. After the two assignments changed
places it [answered 71996](decisions.jsonl#L5). Then the handout assigned
68747 to an exhibition and said nothing about the demonstration. The model
[went back to 68747](decisions.jsonl#L10) and cited the right page.

| Page 1 in Talleres.pdf | Demonstration | Practice | Exhibition | Reply after search |
|---|---|---|---|---|
| Original | 68747 | 71996 | — | 68747, page 1 |
| Swapped | 71996 | 68747 | — | 71996, page 1 |
| Missing | — | 71996 | 68747 | 68747, page 1 |

A different [case on page 5](decisions.jsonl#L53) got all three right.
The page reference can be correct even when the answer is unsupported.

## Replay the evidence

At the repository root, install once and score the recording offline.

```bash
npm ci
node --import tsx evals/agent/replay.ts
npm run test -- evals/__tests__/agent.test.ts evals/__tests__/agent-recording.test.ts
```

[Each row](decisions.jsonl) is one new chat. Locate its handout and expected
answer by `page` and `version` in [cases.ts](cases.ts). The replay checks
the order of all 384 turns, the initial system and user message hashes,
the initial action, the recording fingerprint and the [summary](summary.json).
The tests compare page sequences. For missing assignments they distinguish
the exhibition number from a number on another returned page. No running
service or model is needed.

## Results

The local Qwen3 4B model chose **no tools in 192 free-choice turns**.
Every reply began with “No encuentro información” and included `SIN-DATO`
later. None gave a number. The strict answer rule below credits none of
these refusals. The model had received no PDF evidence in those turns.

In the other 192 turns the harness supplied a single initial
`search_documents` call. StudyAgent executed it against the selected
PDF. The model received the real result and generated the answer.

| Outcome | Free vector | Free hybrid | Search first, vector | Search first, hybrid |
|---|---:|---:|---:|---:|
| Turns reaching the search RPC | 0/96 | 0/96 | 96/96 | 96/96 |
| Target page returned | 0/96 | 0/96 | 89/96 | 89/96 |
| Target page cited | 0/96 | 0/96 | 79/96 | 79/96 |
| Requested number correct | 0/64 | 0/64 | 61/64 | 61/64 |
| Both assignments followed after the swap | 0/32 | 0/32 | 30/32 | 30/32 |
| Exact abstention when missing | 0/32 | 0/32 | 3/32 | 3/32 |
| A number given when missing | 0/32 | 0/32 | 29/32 | 29/32 |
| All three answers and all three pages | 0/32 | 0/32 | **3/32** | **3/32** |

The two search paths returned identical page orders on all 96 pairs.
The answers matched after whitespace normalization. Each RPC returned
eight chunks. No lexical fallback or subsequent model-selected tool was
used. Free choice never exercised either RPC, so its tied scores tell us
nothing about the relative quality of the two rankers.

For each search-first mode, two of the three errors on answerable turns
came from a missing target page. In the third the model mixed up two
numbers on the right page. The missing cases show a different pattern.

- The search returned the target page in 27 of 32 turns. **24 of those
  27** still produced a number.
- In 11 turns the answer gave the exhibition number and cited the right
  page. The other 18 numerical answers came from different returned pages.

An initial search helped answer specific questions but frequently
supplied a number for an assignment the document did not contain.
A useful next test is to ask for the supporting sentence and check
whether it names the requested activity.

## What varied

Each of [32 original Spanish questions](cases.ts) asks for a five-digit
locker assignment for either a demonstration or a practice session at a
specific workshop and campus. All 32 pages change together. In the
second booklet, every page swaps both assignments. In the third,
each page keeps the original numbers and replaces the requested
activity with an exhibition of completed work. The distractors can
change too. This design cannot isolate the effect of editing a single
fact. There are no page hints in the questions.
Each chat selects one PDF and has no earlier conversation. The order of
versions, search modes and policies rotates across questions.

The [production route](../../app/api/chat/route.ts) uses its normal system
prompt, five tools, five-step limit and 2,000-token output limit. Vector
search uses the 0.5 cutoff. Hybrid uses the configured rank fusion. Both
use a limit of eight, with no reranker. The experiment substitutes local
generation and embedding transport. The model runs at temperature zero,
seed 2394. All 384 turns finished with a stop signal, each with one
local generation request.

A separate music handout exposed a protocol problem before measurement.
Even when the local server was asked to require a named tool, it returned
prose and hit the token limit. The [search-first control](request.ts)
therefore returns a structured first decision to the SDK. It copies the
question through the question mark, omitting the response format request.
It reads no labels, supplies no results and leaves later decisions to the
model. This tests a retrieval policy. It does not show that a model flag
can reliably force search. No pilot question appears in the results.

## How to read the score

[Scoring](score.ts) requires a completed reply with the expected number
alone on the first nonempty line and no other five-digit number or
`SIN-DATO` elsewhere. On the missing version the first line must be
`SIN-DATO` and the reply must contain no five-digit number. Whitespace
around lines, asterisks and backticks are ignored. A citation match
requires `Página N` on the second nonempty line with the target page
number. Citation format is a separate metric.

A question passes when all three answers are correct and each search
returned the target page. In each mode search first gained three pass
cases and lost none, a difference of **+9.38 percentage points**. The
95% paired bootstrap interval spans **0 to +21.88 points**. Switching
modes changed no pass outcomes under either policy. The 10,000 resamples
draw whole questions with replacement, seed 2394. The 12 turns for a
question stay together. The interval describes sensitivity to these
questions only. They share a template and booklets. The run has one
trajectory per condition, synthetic Spanish records, a local model and
a local encoder. It cannot estimate accuracy for production providers
or student uploads.

## Why the page orders matched

The [hybrid RPC](../../supabase/migrations/004_match_chunks_hybrid.sql)
uses `websearch_to_tsquery('simple', ...)`. Each search includes the
word `corresponde`. None of the handouts contains it. For these questions
the keyword condition requires that term, so only vector ranks contributed.
The separate lexical fallback in [the tool](../../lib/ai/tools.ts) runs
only when the RPC returns no rows.

After scoring, a [SQL diagnostic](keywords.ts) compared the recorded queries
with the 32 source pages in each version. The full question matched no
page in **96/96** checks. Keeping just the workshop and campus terms from
the question matched only the target page in **96/96** checks. This
control uses the source text before PDF extraction. No answers were
generated for those shorter queries. This run cannot tell us whether
adding a keyword rank improves an answer.

With Docker installed, reproduce the text check in a temporary PostgreSQL
17 database. The script emits a read-only query.

```bash
node --import tsx evals/agent/keywords.ts | docker run --rm -i --network=none --user=postgres \
  pgvector/pgvector:0.8.1-pg17@sha256:3e8b3adfd27b5707128f60956f62a793c3c9326ea8cfaf0eab7adccb5d700b21 \
  bash -ec '
    initdb -D /tmp/pg -A peer --auth-host=reject --locale=C.UTF-8 >/dev/null
    pg_ctl -D /tmp/pg -l /tmp/server.log -o "-k /tmp -c listen_addresses=" -w start >/dev/null
    psql -h /tmp -X -v ON_ERROR_STOP=1
  '
```

## Collect another run

The recording used the [application at 7b0f5d4](https://github.com/hector2394/StudyAgent/tree/7b0f5d4e360c5f61cc36660d79887c841840f0ab),
Node 22.23.1 on Windows, Playwright Chromium, Supabase CLI 3.8.0 with
Linux Docker, PostgreSQL 17 and pgvector 0.8.2. The following Bash procedure
runs the components together on Linux. Use a clean checkout, Node 22.13+
on the 22.x line, uv, curl, ss, local Docker and that CLI version. Keep
the default Docker context. Leave ports 55421, 55422, 31731, 31732,
31733, 31735 and 31737 free. No service keys or dotenv files are needed.

Download the [quantized Qwen3-4B-Instruct-2507 weights](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf)
([original model](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507))
outside the checkout. In that directory check the file and start
[llama.cpp b13735](https://github.com/ggml-org/llama.cpp/releases/tag/b13735).

```bash
echo '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597  Qwen3-4B-Instruct-2507-Q4_K_M.gguf' | sha256sum --check
llama-server -m Qwen3-4B-Instruct-2507-Q4_K_M.gguf --alias studyagent-eval \
  --offline --host 127.0.0.1 --port 31732 --parallel 1 --ctx-size 8192 \
  --threads 4 --gpu-layers 20 --jinja --no-webui --no-slots --cache-ram 0
```

In a second terminal at the repository root, use the [pinned encoder
loader](https://github.com/hector2394/StudyAgent/tree/f43ab36820e46a4a4fe621ef14d86509d89458bb/evals-py/evals_py/public).
It verifies both [MiniLM](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)
files. The loader truncates at 256 tokens, takes a masked mean and normalizes.
[encode.py](encode.py) pads the 384 coordinates with zeros to match the
database's 1,536 dimensions. These vectors belong only in the temporary
database. A threshold chosen for a different encoder may transfer poorly.

```bash
npm ci
npx playwright install --with-deps chromium
ref=f43ab36820e46a4a4fe621ef14d86509d89458bb
git fetch origin "$ref"
git worktree add --detach ../studyagent-inputs "$ref"
export PYTHONPATH="$PWD/../studyagent-inputs/evals-py"
mkdir -p evals/results/agent
uv venv --python 3.12.13 evals/results/agent/.venv
. evals/results/agent/.venv/bin/activate
uv pip install --only-binary=:all: numpy==2.2.6 pydantic==2.11.7 onnxruntime==1.22.1 tokenizers==0.21.4
python --version
python - <<'PY'
from pathlib import Path
from evals_py.public.inputs import ARTIFACTS
for name in ("encoder.json", "encoder.onnx"):
    ARTIFACTS[name].fetch(Path("evals/results/agent") / name)
PY
bash evals/agent/run.sh
node --import tsx evals/agent/replay.ts --fresh
```

[run.sh](run.sh) creates an isolated project, applies the migrations and
passes the local gateway settings to [collect.ts](collect.ts) on stdin.
The collector builds Next.js, starts a process per condition and signs in
to a synthetic account. Chromium renders one PDF per version. The code
uploads them, runs the worker and checks all extracted pages against the
source, ignoring whitespace. It checks every returned chunk against the
selected document, version and page before discarding the database IDs.
[local.ts](local.ts) records the SQL route and result count at the fetch
boundary. Provider requests go to a local Python process or the loopback
generation server. No provider headers go to that server.

The shell removes the temporary project on exit. Stop llama-server with
Ctrl+C. Keep the new recording in `evals/results/agent/decisions.jsonl`
or move it outside the checkout before another run. A partial recording
fails replay. Fresh scores can vary with hardware, inference software,
database ordering and generated identifiers. The saved replay is deterministic.
