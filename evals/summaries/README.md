# Summarizing a long PDF

`generate_summary` reads the selected document in chunk order. A successful
read can still omit the end of a document when the API limits returned rows.
The tool checks the exact count, document ID and contiguous chunk indices
before asking the model for a summary. It refuses an incomplete read.

## Choose a budget

Leave `SUMMARY_HIERARCHICAL` unset for one call. Set it to `1` on the server
and restart the app or MCP process to allow more calls. No migration or
model change is required.

| Limit per invocation | Default | Hierarchical |
| --- | --- | --- |
| Source text per prompt | 64 KiB | 16 KiB |
| Ordered batches | One | Up to six |
| Model calls | One | One for a single batch, otherwise one per batch plus one final call |
| Sources | Document | Document for one batch, otherwise distinct pages from the indexed rows |

Both paths read at most 96 chunks. Sizes are UTF-8 bytes of indexed text,
including overlap and blank-line separators. They exclude the prompt
instructions. A byte budget cannot guarantee a fit in every model's context.
The [planner](../../lib/ai/summary.ts) keeps chunks whole and fills batches
in order. One oversized chunk or too many batches stops the operation before
generation. A multi-pass summary can therefore handle more total text, but
there is no guarantee that every document below 96 KiB fits.

For multiple batches the model writes notes in sequence. Each note has a
384-token output cap and a 2 KiB byte limit. The final request summarizes
the notes in order using the existing length prompt and 2,000-token cap.
The tool never publishes partial notes. A provider error, empty reply,
truncation or cancellation returns an empty summary with a message. The
agent can ask the user to split an oversized PDF. Page numbers come from
the database. They show which pages were read. Individual claims can still be wrong.
A missing page number stays null.

A shared 40-second deadline covers the read and generation. It applies to
one invocation, so earlier chat steps can still leave less time in the
route. Requests disable SDK retries. The `[ai/summary]` record on stderr
contains the generation status, elapsed milliseconds, batches, attempted
and metered calls, and reported input and output tokens. Generation time
excludes the database read. Missing usage can make token totals partial.
The estimate is null unless every attempted call reported usage and both
`CHAT_INPUT_COST_USD_PER_MILLION` and `CHAT_OUTPUT_COST_USD_PER_MILLION`
are positive. This covers the summary calls only. It excludes the outer
agent loop and any work billed after cancellation.

## Which details survive compression?

Three original Spanish [reports](fixtures.ts) each have eight pages. Each
page contains a field observation with a code and a duration. Both strategies
use the same page-aware chunker and the same final prompt for a long summary.
The reports are 16,838 to 16,856 bytes after joining. All split seven pages
to one, which gives the last page a batch to itself.

The first check looked for each code and its exact duration followed by
`minutos` in the same sentence. It counted **0 of 24** pairs in direct
summaries and **3 of 24** in hierarchical summaries. Reading the
[outputs](results.json) exposed a scoring problem. The model wrote
`(TE-11, 37 min)` in one report and `(32 min, AR-11)` in another. Both are
correct. The literal rule missed both. It only caught the last page of
each hierarchical summary.

Simply accepting abbreviations anywhere in a sentence would also accept
swapped values in a list. A second rule, designed **after reading those
outputs**, checks each sentence and parenthesis for exactly one distinct
code and one integer duration in `min` or `minutos`. Either order counts.
If a code has conflicting durations it gets no credit.

To test this rule, the [second run](rotated.json) moved every duration to
a different code. Each page took the next page's value, wrapping at the
end. The vocabulary and set of numbers stayed the same. A summary copied
from the first run would have the wrong assignments on all 24 pages.

| Input | Strategy | Summaries completed | Literal pairs | Unambiguous pairs | Pairs under the other key |
| --- | --- | ---: | ---: | ---: | ---: |
| Original | Direct | 3/3 | 0/24 | 0/24 | 0/24 |
| Original | Hierarchical | 3/3 | 3/24 | 24/24 | 0/24 |
| Rotated | Direct | 3/3 | 0/24 | 0/24 | 0/24 |
| Rotated | Hierarchical | 2/3 | 9/24 | 16/24 | 0/24 |

The two completed hierarchical summaries followed all 16 changed assignments.
The third, for the archive, lost the final call after both sets of notes
came back. The local server logged a cancellation. The cause is unknown.
The run exited with an error. The missing summary counts as zero on all eight
pages. The direct summaries often listed the durations and the endpoints of
a code range. A reader could infer some associations from that order, but
the scoring rule requires explicit pairs.

| Input | Strategy | Reported input tokens | Reported output tokens | Median time per document |
| --- | --- | ---: | ---: | ---: |
| Original | Direct | 13,100 | 1,797 | 177.5 s |
| Original | Hierarchical | 14,866 | 3,671 | 180.6 s |
| Rotated | Direct | 13,100 | 1,694 | 199.7 s |
| Rotated | Hierarchical | 14,348 | 3,299 | 218.1 s |

Token totals include only completed calls. The last row lacks usage for the
cancelled request. Times include that attempt. All twelve attempts took more
than 40 seconds on this machine. The comparison allows 600 seconds per
summary to isolate compression. It gives no evidence that this local model
can serve these requests within the app deadline.

These are three templates with a repeated structure and one decoding
configuration. Reassigning values tests whether the output tracks the input.
It does not measure prose quality, factual accuracy outside these pairs,
or performance on other documents. The extra calls and the incomplete run
are reasons to keep the multi-pass path opt-in.

## Replay

From the repository root, run the [offline checks](../__tests__/summaries.test.ts).
They verify the hashes of the prompts built from the original chunks,
rescore the saved outputs, and check examples of swapped and conflicting
values. No credentials, model download or database are needed.

```bash
npm ci
npm run test -- evals/__tests__/summaries.test.ts lib/ai/__tests__/summary.test.ts lib/ai/__tests__/tools.test.ts
```

To regenerate the outputs, use a dedicated machine or loopback server.
The recorded run used Node 22.23.1, [llama.cpp b13735](https://github.com/ggml-org/llama.cpp/releases/tag/b13735),
Vulkan on an RTX 4060 Ti and
[Qwen3-4B-Instruct-2507 Q4_K_M](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q4_K_M.gguf).
Verify SHA-256 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`.
From the directory containing the model, start the server.

```bash
llama-server -m Qwen3-4B-Instruct-2507-Q4_K_M.gguf --alias studyagent-eval --offline --host 127.0.0.1 --port 31732 --parallel 1 --ctx-size 16384 --threads 4 --gpu-layers 20 --jinja --no-webui --no-slots --cache-ram 0
```

In another terminal at the repository root, run each condition. Restart
the same server between runs to match the recorded setup.

```bash
node --import tsx evals/summaries/run.ts
node --import tsx evals/summaries/run.ts --rotate
```

The [runner](run.ts) sends only these fixtures to loopback, with temperature
zero and seed 2394. Within each run it alternates which strategy goes
first. Compare `evals/results/summaries/results.json` and
`evals/results/summaries/rotated.json` to the saved files above. Each call
records a prompt hash, token counts and finish reason. An incomplete
summary makes the command fail. Local timing varies and greedy output can
change with hardware or inference builds.
