# StudyAgent MCP server

The local stdio server exposes `search_documents`, `generate_quiz`, `generate_summary`, `generate_flashcards`, and `explain_concept`. It reuses `createAgentTools(context)`, including the same zod schemas, descriptions, and implementations as `/api/chat`.

## Security boundary

The server uses the service-role client, which bypasses RLS. A fixed, validated `MCP_USER_ID` is the isolation boundary: context loading selects only that user's ready documents, and every tool filters against `allowedDocumentIds`. There is no per-request session or multi-user authentication.

Never expose this process through a port, tunnel, shared service, or untrusted client. Run it only as local stdio for one trusted desktop client. Keep `SUPABASE_SERVICE_ROLE_KEY`, provider keys, private document content, tool inputs, and results out of logs and configuration committed to Git. All server logs use stderr because stdout belongs to MCP.

## Environment

Complete the [local app setup](setup.md) in a disposable development
project. Create a dedicated test account and ingest one short synthetic
handout with text on page 1. Ingestion uses the configured embedding
provider. Wait for the handout to be ready and keep it as the account's
only ready document. The example searches **all** ready documents for
that user and prints matching text to your terminal.

The server reads `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`OPENAI_API_KEY` and `MCP_USER_ID`. Set `MCP_USER_ID` to the test account's
UUID in the checkout's ignored `.env.local`. Keep the app and provider
settings in that file. Run `npm run doctor -- --mcp` to check the full
app setup and the additional MCP setting.

Check for [inherited variables](https://nodejs.org/api/cli.html#--env-filefile)
before starting. An existing value in the client's environment can take
precedence over the file. Restart the MCP server after adding documents
so it refreshes the [list of ready documents](../mcp-server/context.ts).

## Check a search with Inspector

From the repository root on Linux or macOS, use the
[Inspector CLI](https://modelcontextprotocol.io/docs/tools/inspector).
This example uses Node 22.24.0. The Inspector package has its own Node
requirements. The first run may ask to install the pinned client.
Use only local stdio for one trusted user. The service role bypasses RLS.

```bash
repo="$(pwd -P)"
node_bin="$(node -p 'process.execPath')"
inspect_studyagent() {
  npm exec --ignore-scripts --package=@modelcontextprotocol/inspector@2.21.0 -- \
    mcp-inspector --cli "$node_bin" --import tsx --env-file="$repo/.env.local" \
    "$repo/mcp-server/index.ts" "$@" --format json
}
inspect_studyagent --method tools/list
inspect_studyagent --method tools/call --tool-name search_documents --tool-arg 'query=page 1'
```

Check the five tool names listed above. The search should return a chunk
from the ready handout and a matching title and page in `sources`. The
[page lookup](../lib/ai/tools.ts) reads indexed chunks directly. This checks
the client and document selection without calling an embedding model.
Other searches can send text to a provider. Keep the output private.

## Desktop configuration

In the [VS Code user MCP configuration](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration),
use the absolute paths printed by `node -p 'process.execPath'` and
`pwd -P` in the checkout. The example uses a Linux home directory.
On macOS, substitute the actual checkout and Node paths throughout.
Keep the arguments separate, including paths that contain spaces.

Use Node 22.13 or later on the 22.x line for this example. If the server
runs on Node 20.19 or later on the 20.x line, insert
[`--experimental-websocket`](https://nodejs.org/download/docs/latest-v20.x/api/cli.html#--experimental-websocket)
before `--import` in the server arguments. Without a WebSocket constructor,
[Supabase](https://supabase.com/changelog/37869-change-in-realtime-js-affecting-node-js-22)
can exit before it loads any documents, even on a page lookup.

```json
{
  "servers": {
    "studyagent": {
      "type": "stdio",
      "command": "/opt/node/bin/node",
      "cwd": "/home/alex/Course Notes/StudyAgent",
      "args": [
        "--import",
        "tsx",
        "--env-file=/home/alex/Course Notes/StudyAgent/.env.local",
        "/home/alex/Course Notes/StudyAgent/mcp-server/index.ts"
      ]
    }
  }
}
```

Set `cwd` even when the entry point is absolute. Node resolves the
`tsx` loader from the working directory. Starting elsewhere can fail
with `ERR_MODULE_NOT_FOUND` before the server reads its settings.
Use Node directly so the launcher writes no package-script banner to
the protocol stream. On Windows, use absolute Windows paths and escape
backslashes in JSON. `npm run mcp` remains available for a manual launch
from the checkout. Clients that use `mcpServers` instead of `servers`
have a different configuration format. Use their working directory
setting or a trusted local launcher that enters the checkout first.

## Verification

The CLI check used Ubuntu 24.04.5, Node 22.24.0 and Inspector 2.21.0 with local
Supabase. It listed the five tools and returned only the configured
user's ready page. A pending document and a second user's ready
document also had text on page 1. Neither appeared in the reply.
The desktop configuration is an example. The GUI and macOS were not
tested.

Run `npm run test -- mcp-server/__tests__/stdio.test.ts` to check the
real stdio server with the SDK client and a loopback database fixture.
The test requires no provider or Supabase credentials. See
[ADR 0003](adr/0003-servidor-mcp.md) for the trust boundary.

