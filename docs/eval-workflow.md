# Run a private evaluation in GitHub Actions

Use **Actions → RAG eval → Run workflow** on a reviewed revision.
This is a manual, billable run against a configured Supabase instance.
Use a dedicated test instance and material approved for every selected
provider. The service role can read across accounts. Keep one owner per
case and check that all referenced documents are ready.

## Configure the run

1. Prepare UTF-8 JSONL outside the checkout using the
   [case schema](../evals/types.ts). Each case needs a unique ID, a
   question, a reference answer and one or more document IDs. Supply
   the relevant chunk IDs for cases with retrieval labels.
2. Store one line of Base64 in the Actions secret `EVAL_DATASET_BASE64`.
   Base64 only transports the bytes. Keep the encoded value private.
   For example, with the GitHub CLI in your own repository, pipe the
   input directly into the secret without printing it.

   ```bash
   base64 < "$HOME/private/study-cases.jsonl" | tr -d '\r\n' | gh secret set EVAL_DATASET_BASE64
   ```

   The [GitHub secret size limit](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)
   applies to the **encoded** value. For larger sets, run
   `npm run eval -- /absolute/path/to/cases.jsonl` locally on Node 22.13+
   in the 22.x line. On Node 20.19+ in the 20.x line, use
   `node --experimental-websocket --import tsx --env-file=.env.local evals/runner.ts /absolute/path/to/cases.jsonl`.
   If the secret is unset, the workflow reads `evals/dataset.jsonl`. The
   checked-in template has no cases. Keep personal data out of Git.
3. Configure the `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   and `OPENAI_API_KEY` secrets. Google chat also needs
   `GOOGLE_GENERATIVE_AI_API_KEY`. Cohere reranking needs
   `COHERE_API_KEY`. Embeddings still use OpenAI.
4. Choose retrieval mode, reranker and provider. A missing required
   setting, an empty dataset, invalid rows or duplicate IDs stop the
   run before the evaluator starts. A failure during evaluation can
   still incur charges.

## Read the result

The job summary and `eval-results` artifact contain the three selected
modes, completed and labeled counts, retrieval and generation averages,
and mean and p95 latency. With no retrieval labels, retrieval metrics
show `N/A` in the summary and `null` in JSON. The artifact contains
`studyagent-eval.json`. Treat these numbers as public.
[Readers can download workflow artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts).

A green run means the evaluator produced one report with the expected
configuration, case order and labels, and no reported case errors.
With reranking enabled, the TypeScript evaluator fails a case if the
provider throws or returns a missing, repeated or out-of-range index.
The LLM must score every candidate once before truncation. Cohere
returns only the requested top N, or the full pool if it is smaller.
An empty pool needs no reranking. Chat keeps its usual fallback to
the original ranking when a reranker throws.

The workflow recomputes retrieval metrics from the ranked chunk IDs
and checks the reported totals against the case measurements. It
sets no quality threshold. Compare equivalent datasets and
model versions before interpreting a change. For per-case comparisons,
use [the local harness](../evals/README.md) and keep its full reports
private.

If validation fails, the job reports the stage without printing input
lines or provider errors. Check the settings, IDs and data locally
before deciding whether to repeat a paid run. The credential-free
`npm run test -- evals/__tests__/ci.test.ts` exercises the workflow
entry point with a temporary runner fixture.
