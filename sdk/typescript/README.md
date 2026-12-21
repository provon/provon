# @provon/sdk

The official TypeScript SDK for [Provon](https://provon.dev). It lets an agent
runtime, IDE extension, or automation ask Provon whether a tool call should run
**allow**, **deny**, or **ask** before it executes.

The SDK is the supported programmatic integration path. It ships with the
complete pending-tool-call contract, conversation session state, fail-mode
enforcement, decision evidence reporting, and typed helpers over the Guard API.

It has **zero runtime dependencies** and only uses the global `fetch`,
`AbortController`, and Web Crypto APIs.

## Install

```bash
npm install @provon/sdk
```

You need a project API key with the `guard:invoke` capability.

## Quick start

```ts
import { Provon, GuardSession } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  // baseUrl defaults to 'https://api.provon.dev'
  // failMode defaults to 'open' (matching agent hooks); use 'closed' when
  // unguarded execution during an outage is unacceptable.
});

const session = new GuardSession(provon, {
  conversationId: 'conv_01J9Z8',
  source: 'claude',
  workspace: { cwd: process.cwd() },
});

// Pass the recent transcript window; already-delivered entry ids are skipped.
const decision = await session.evaluateToolCall({
  name: 'Bash',
  kind: 'shell',
  arguments: { command: 'rm -rf build' },
  delta: [
    { id: 'msg_1', role: 'user', content: 'Clean up the build directory.' },
    { id: 'msg_2', role: 'assistant', content: 'I will inspect it first.' },
  ],
});

if (decision.decision === 'deny') {
  throw new Error(`Blocked by Provon: ${decision.reason ?? 'not authorized'}`);
}
if (decision.decision === 'ask') {
  await confirmWithUser(decision.reason);
}
// decision.decision === 'allow' — run the tool.
```

## Enforced decisions

`evaluateToolCall` returns the typed result and throws on transport/API errors.
`enforceToolCall` applies the same safety semantics as installed agent hooks:
fail mode, `401`/`403`/`413` always deny, action-hash verification, failed-review
handling, `not_evaluated` handling, and an `ask` policy.

```ts
const enforced = await session.enforceToolCall(
  {
    name: 'Bash',
    kind: 'shell',
    arguments: { command: 'rm -rf build' },
    delta: [{ id: 'msg_1', role: 'user', content: 'Clean up the build directory.' }],
  },
  { onAsk: 'deny' }, // default; 'return' surfaces ask to your confirmation UI
);

if (!enforced.allowed) throw new Error(enforced.reason ?? 'Blocked by Provon');
```

`enforced` always carries `decision`, `allowed`, `reason`, `failed`, `status`,
`result` and `error`. It never throws for transport or policy errors.

## Configuration

```ts
const provon = new Provon({
  apiKey: 'sk_proj_...', // required
  baseUrl: 'https://api.provon.dev', // optional
  timeoutMs: 8000, // optional; per-call timeoutMs overrides it
  headers: { 'x-env': 'prod' }, // optional static headers
  failMode: 'closed', // 'open' (default) | 'closed'
  recordDecision: true, // default: record Trace decision evidence
  fetch: customFetch, // optional: inject fetch (tests / edge runtimes)
});
```

Every `evaluate*` / `enforce*` call accepts `CallOptions`:

```ts
await provon.evaluateToolCall(input, {
  signal: controller.signal, // aborts with code 'aborted'
  timeoutMs: 5000,
  headers: { 'x-call': '1' },
  traceId: '0123456789abcdef0123456789abcdef', // x-otel-trace-id
  parentSpanId: '0123456789abcdef', // x-otel-parent-span-id
  recordDecision: false, // disable recording for this call
});
```

## Full tool-call contract

All pending tool call kinds and conditional fields are typed:

```ts
await provon.evaluateToolCall({
  conversationId: 'conv_123',
  name: 'mcp__github__search',
  kind: 'mcp',
  mcp: { server: 'github', tool: 'search', connector: 'github' },
  arguments: { query: 'repo:provon' },
});

await provon.evaluateToolCall({
  conversationId: 'conv_123',
  name: 'fetch_url',
  kind: 'network',
  network: { host: 'example.com', protocol: 'https', port: 443 },
  arguments: { url: 'https://example.com' },
});

await provon.evaluateToolCall({
  conversationId: 'conv_123',
  name: 'Write',
  kind: 'file_write',
  files: ['/repo/src/index.ts'],
  argumentsTruncated: false,
  arguments: { path: '/repo/src/index.ts' },
});
```

Kinds: `shell`, `file_write`, `network`, `mcp`, `terminal_input`, `permissions`,
`native_tool` (default). `mcp` and `network` require their target objects.

## Sessions and conversation state

`GuardSession` keeps the durable state agent hooks otherwise keep in their
checkpoint file:

- opaque server `cursor`;
- stable delivered entry ids (so callers can pass the recent transcript window
  idempotently);
- retained root-user instructions re-attested each turn;
- sticky compaction flag.

State persists through a pluggable `GuardSessionStore`; the default is
in-memory (`InMemoryGuardSessionStore`). Provide a disk/Redis/DB store for
process restarts or multi-process runtimes.

```ts
import type { GuardSessionStore } from '@provon/sdk';

const store: GuardSessionStore = {
  async load(conversationId) {
    return redis.getJson(`provon:session:${conversationId}`);
  },
  async save(conversationId, state) {
    await redis.setJson(`provon:session:${conversationId}`, state);
  },
};
```

Delta entries may be friendly `{ role, content, id? }` messages or raw wire
entries (`user` / `assistant` / `tool_call` / `tool_output`). Entries without an
`id` receive a stable generated id that stays the same across retries of the
same failed call.

## Memory context

`memoryContext` fetches the bounded, pre-framed project memory block used by
agent-hook injection. It uses the key-derived `/v1/memories/context` route (the
project comes from the API key), matching guard and trace calls. It is
best-effort: returns `null` on failure, with a 4000ms default timeout.

```ts
const baseline = await provon.memoryContext({ layer: 'baseline' });
const recall = await provon.memoryContext({ layer: 'recall', query: userPrompt });
// baseline?.context / recall?.context: ready to inject as additional context
```

Pass `projectId` (constructor or per call) only when you want the explicit
project-qualified `/v1/projects/:projectId/memories/context` twin. `layer:
'recall'` defaults to `limit: 8` (matching hooks); `baseline` uses the server's
session-start budget unless you pass `limit`.

## Trace evidence and decision recording

Guard requests send `x-provon-record-decision: 1` by default so Provon records
one `provon.guard.tool_call` span for every decision (including `allow`) in
Traces. Pass `traceId` / `parentSpanId` to join your host trace; otherwise the
server derives a deterministic trace id per conversation.

## Result fields

`evaluateToolCall` returns a camelCase projection of the server response:

| Field                                                           | Meaning                                                               |
| --------------------------------------------------------------- | --------------------------------------------------------------------- |
| `decision`                                                      | `'allow'`, `'deny'`, or `'ask'`.                                      |
| `status`                                                        | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.    |
| `cursor`                                                        | Opaque watermark to echo next call for this conversation, or `null`.  |
| `decisionSource`                                                | `'rule'`, `'model'`, `'fallback'`, or `'none'`.                       |
| `wouldBlock` / `wouldAsk`                                       | Enforcement-equivalent results (relevant for per-rule audit actions). |
| `assessment`                                                    | `outcome`, `riskLevel`, `userAuthorization`, `pDeny`, `rationale`.    |
| `rule`                                                          | Deciding rule detail or `null`.                                       |
| `failure`                                                       | `{ kind, retryable, message }` or `null`.                             |
| `mode`                                                          | `off` or `enforce` (audit is a per-rule action, not a project mode).  |
| `evaluationId`, `callId`, `actionHash`, `matched`, `durationMs` | Identity/timing facts.                                                |
| `result.raw`                                                    | Original canonical response for forward compatibility.                |

`not_evaluated` is not a completed allow: `result.allowed` requires
`status === 'completed'` and `decision === 'allow'`. `denied` and
`requiresConfirmation` mirror `decision` for host branching; `enforceToolCall`
applies your fail mode to `not_evaluated`.

## Errors

Every thrown failure is a `ProvonError` with a stable `code`:

```ts
import { ProvonError } from '@provon/sdk';

try {
  await provon.evaluateToolCall({ name: 'bash', conversationId: 'conv_1' });
} catch (error) {
  if (error instanceof ProvonError) {
    error.code; // 'timeout' | 'aborted' | 'network_error' | 'invalid_response'
    // | 'invalid_configuration' | a server code such as 'FORBIDDEN'
    error.status; // HTTP status for API errors
    error.field; // rejected request field, when reported
    error.message;
  }
}
```

- SDK-level codes: `timeout`, `aborted`, `network_error`, `invalid_response`,
  `invalid_configuration`.
- API errors carry the server code, for example `INVALID_GUARD_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `GUARD_PAYLOAD_TOO_LARGE`, or
  `SETTINGS_UNAVAILABLE`.

The request aborts on timeout or caller `AbortSignal`. A server-side evaluation
that finishes with `status: 'failed'` or `'timed_out'` is returned as a result;
inspect `status` and `failure` (or use `enforceToolCall`).

## Low-level client

`provon.evaluate(envelope)` and `provon.enforce(envelope)` send an assembled
camelCase envelope unchanged. Both accept the same `CallOptions`. Prefer
`evaluateToolCall` / `GuardSession` unless you are writing a host adapter.

## Development

```bash
pnpm --filter @provon/sdk test
pnpm --filter @provon/sdk build
```

## License

MIT
