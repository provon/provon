# @provon/sdk

The official TypeScript SDK for the [Provon](https://provon.dev) guardrail
evaluation API. It lets an agent hook, IDE extension, or automation ask Provon
whether a tool call should run **allow**, **deny**, or **ask** a human before it
executes.

The SDK is a thin, typed client over `POST /v1/guard`. It has
**zero runtime dependencies** and only uses the global `fetch` and
`AbortController`, so it runs in Node.js 18+ and in modern browsers and edge
runtimes.

## Install

```bash
npm install @provon/sdk
# or
pnpm add @provon/sdk
```

You need a project API key with the `guard:invoke` capability.

## Quick start

```ts
import { Provon } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
});

const result = await provon.evaluateToolCall({
  name: 'bash',
  conversationId: 'conv_01J9Z8',
  kind: 'shell',
  arguments: { command: 'rm -rf build' },
  cwd: process.cwd(),
  delta: [
    { id: 'msg_1', role: 'user', content: 'Clean up the build directory.' },
    { id: 'msg_2', role: 'assistant', content: 'I will inspect it first.' },
  ],
  workspace: { cwd: process.cwd(), gitBranch: 'main' },
});

if (result.decision === 'deny') {
  throw new Error(`Blocked by Provon: ${result.reason ?? 'not authorized'}`);
}

if (result.decision === 'ask') {
  // Pause and confirm with the user before running the call.
  await confirmWithUser(result.reason);
}

// result.decision === 'allow' — run the tool call.
```

The request is incremental: keep a stable `conversationId`, send only the new
entries in `delta`, and echo the previous response's opaque `cursor` on the next
call. The SDK is stateless — cursor persistence stays in your hook or host:

```ts
const first = await provon.evaluateToolCall({
  name: 'bash',
  conversationId: 'conv_01J9Z8',
  delta: [{ id: 'e1', role: 'user', content: 'Run the tests.' }],
});

const next = await provon.evaluateToolCall({
  name: 'bash',
  conversationId: 'conv_01J9Z8',
  cursor: first.cursor ?? undefined,
  delta: [{ id: 'e2', role: 'assistant', content: 'Tests pass.' }],
});
```

A user delta message is sent to the server as
`{ kind: 'user', source: 'root_user' }`, because only direct human instructions
authorize an action. Parent-agent or automation messages should be sent through
the raw envelope below with the correct `source`.

## Reading the verdict

`evaluateToolCall` returns a camelCase projection of the server response:

```ts
result.decision; // 'allow' | 'deny' | 'ask'
result.status; // 'completed' | 'not_evaluated' | 'failed' | 'timed_out' | 'aborted'
result.wouldBlock; // enforcement-equivalent result (true in audit mode)
result.wouldAsk;
result.decisionSource; // 'rule' | 'model' | 'fallback' | 'none'
result.assessment; // { outcome, riskLevel, userAuthorization, pDeny, rationale } | null
result.rule; // deciding rule detail | null
result.failure; // { kind, retryable, message } | null
result.durationMs;
result.evaluationId;
result.cursor; // opaque watermark to echo as `cursor` on the next delta, or null
result.actionHash;
result.raw; // original canonical response
```

In `audit` mode the API always returns `decision: 'allow'`; use `wouldBlock` and
`wouldAsk` to see what enforcement would do. A `status` of `not_evaluated`
means the review did not run — it must not be treated as a policy allow.

## Raw envelope escape hatch

If your adapter already builds the wire contract, send it directly. The envelope
uses canonical camelCase field names and is the same pending-tool-call payload
`POST /v1/guard` accepts; there is no `stage` field:

```ts
import { Provon } from '@provon/sdk';

const result = await provon.evaluate({
  conversationId: 'conv_123',
  cursor: 'cur_previous',
  source: 'codex',
  delta: [
    {
      id: 'entry_1',
      kind: 'tool_call',
      callId: 'call_1',
      name: 'Bash',
      arguments: { command: 'git push' },
    },
  ],
  toolCall: {
    kind: 'shell',
    name: 'Bash',
    callId: 'call_1',
    arguments: { command: 'git push' },
  },
  runtime: { sandboxMode: 'workspace-write', network: 'restricted' },
});
```

## Configuration

```ts
const provon = new Provon({
  apiKey: 'sk_proj_...', // required
  baseUrl: 'https://api.provon.dev', // optional, default
  timeoutMs: 8000, // optional, default 8000
  fetch: customFetch, // optional: inject fetch (tests / edge runtimes)
});
```

## Errors

Every failure is a `ProvonError` with a stable `code`:

```ts
import { Provon, ProvonError } from '@provon/sdk';

try {
  await provon.evaluateToolCall({ name: 'bash', conversationId: 'conv_1' });
} catch (error) {
  if (error instanceof ProvonError) {
    error.code; // 'timeout' | 'network_error' | 'INVALID_REQUEST' | ...
    error.status; // HTTP status for API errors
    error.field; // rejected request field, when reported
    error.message;
  }
}
```

- SDK-level codes: `timeout`, `network_error`, `invalid_response`,
  `invalid_configuration`.
- API errors carry the server code, for example `INVALID_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, or `SETTINGS_UNAVAILABLE`.

The request is aborted with `AbortController` after `timeoutMs`. A server-side
evaluation that finishes with `status: 'failed'` or `'timed_out'` is still a
successful HTTP response and is returned as a result, so inspect `status` and
`failure` rather than relying on exceptions.

## TypeScript

All request, response, and option types are exported:

```ts
import type {
  EvaluateToolCallInput,
  EvaluateResult,
  GuardrailEvaluationRequest,
  ProvonOptions,
} from '@provon/sdk';
```

## Development

```bash
pnpm --filter @provon/sdk test
pnpm --filter @provon/sdk build
```

## License

MIT
