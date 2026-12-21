---
description: Install and use @provon/sdk — evaluate tool calls, enforce fail modes, manage conversation state with GuardSession, and emit Trace decision evidence.
updated: 2026-12-19
---

# TypeScript SDK

`@provon/sdk` is the official TypeScript client for Provon guard decisions. It
runs on Node 22+ via global `fetch`/`AbortController`/Web Crypto and has zero
runtime dependencies; it is the supported programmatic integration path for
your own runtime. (Browser callers must proxy through your own server rather
than exposing a project API key in browser code.)

```mermaid
flowchart LR
  A["Tool call + transcript window"] --> S["GuardSession / evaluateToolCall"]
  S --> E["Provon guard evaluation"]
  E --> R["EvaluateResult / EnforcementResult"]
  R --> D{"allow / deny / ask"}
```

## Install and initialize

```bash
npm install @provon/sdk   # or: pnpm add @provon/sdk
```

One client per project key, reused across calls. The key needs `guard:invoke`
(the default project key includes it); the project is derived from the key.

```ts
import { Provon } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  // baseUrl defaults to 'https://api.provon.dev'
  // baseUrl: 'http://127.0.0.1:3000', // self-hosted / local
  // timeoutMs: 8000, // default; per-call timeoutMs overrides it
  // headers: { 'x-env': 'prod' }, // static headers
  // failMode: 'open', // 'open' (default) | 'closed' — used by enforceToolCall
  // recordDecision: true, // default: record a Trace decision span per evaluation
});
```

## Evaluate a tool call

`evaluateToolCall` maps friendly camelCase input to the wire envelope and
returns a camelCase `EvaluateResult`.

```ts
const decision = await provon.evaluateToolCall({
  conversationId: 'session_123',
  name: 'Bash',
  kind: 'shell', // defaults to 'native_tool'
  arguments: { command: 'rm -rf build' },
  callId: 'call_2',
  cwd: '/repo',
  justification: 'The user asked to clean the build directory.',
  delta: [
    { id: 'msg_1', role: 'user', content: 'Clean up the build directory.' },
    { id: 'msg_2', role: 'assistant', content: 'I will confirm the contents first.' },
  ],
});

if (!decision.allowed) {
  // Branch on decision.decision ('deny' | 'ask') or the helpers below.
}
```

All pending tool-call kinds and conditional fields are typed:

| Kind                                                       | Required target fields                                |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| `shell` / `terminal_input` / `permissions` / `native_tool` | —                                                     |
| `mcp`                                                      | `mcp: { server, tool?, connector? }`                  |
| `network`                                                  | `network: { host, protocol?, port?, triggerCallId? }` |
| `file_write`                                               | optional `files: string[]`                            |

Set `argumentsTruncated: true` when you truncated arguments before sending.

```ts
await provon.evaluateToolCall({
  conversationId: 'session_123',
  name: 'mcp__github__search',
  kind: 'mcp',
  mcp: { server: 'github', tool: 'search', connector: 'github' },
  arguments: { query: 'repo:provon' },
});
```

## Enforce with fail mode

`enforceToolCall` applies the same safety semantics as installed agent hooks:
`failMode` on transport errors, always deny on `401`/`403`/`413`, action-hash
verification, failed-review handling, `not_evaluated` handling, and an ask
policy. It never throws for transport or policy errors.

```ts
const enforced = await provon.enforceToolCall(
  {
    conversationId: 'session_123',
    name: 'Bash',
    kind: 'shell',
    arguments: { command: 'rm -rf build' },
    delta: [{ id: 'msg_1', role: 'user', content: 'Clean up the build directory.' }],
  },
  {
    onAsk: 'deny', // default; 'return' surfaces ask to your confirmation flow
  },
);

if (!enforced.allowed) throw new Error(enforced.reason ?? 'Blocked by Provon');
```

`enforced` carries `decision`, `allowed`, `reason`, `failed`, `status`,
`result` and `error`. Key rules:

- Transport/API errors follow `failMode` (`open` allows with `failed: true`,
  `closed` denies). `401`/`403`/`413` always deny.
- The echoed `actionHash` is verified against the action you sent; mismatch
  denies.
- `not_evaluated` is treated through `failMode`; it is never a completed allow.
- `failed`/`timed_out`/`aborted` honor the server's project failure-policy
  decision while flagging `failed: true`.
- A rejected cursor is cleared and retried once without it.

## Sessions and conversation state

`GuardSession` owns the state agent hooks otherwise persist in a checkpoint
file: the opaque cursor, delivered entry ids, retained root-user instructions
and sticky compaction flag. Pass the recent transcript window with stable ids;
already-delivered entries are skipped automatically.

```ts
import { GuardSession } from '@provon/sdk';

const session = new GuardSession(provon, {
  conversationId: 'session_123',
  source: 'claude',
  runtime: { sandboxMode: 'workspace-write', network: 'restricted' },
  workspace: { cwd: '/repo', gitBranch: 'main' },
});

const result = await session.enforceToolCall({
  name: 'Bash',
  kind: 'shell',
  arguments: { command: 'rm -rf build' },
  delta: [
    { id: 'msg_1', role: 'user', content: 'Clean up the build directory.' },
    { id: 'msg_2', role: 'assistant', content: 'I will inspect it first.' },
  ],
});
```

`delta` accepts friendly `{ role, content, id? }` messages or raw wire entries
(`user`, `assistant`, `tool_call`, `tool_output`). Entries without an `id`
receive a stable generated id that stays the same when the same failed call is
retried.

State persists through a pluggable `GuardSessionStore`; the default is
in-memory. For process restarts or multi-process runtimes, back it with disk,
Redis, or your database:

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

const session = new GuardSession(provon, { conversationId: 'session_123', store });
```

## Memory context

`memoryContext` fetches the bounded, pre-framed project memory block that agent
hooks inject. By default it calls the key-derived `/v1/memories/context` route
(project derived from the API key, like guard and traces). It is best-effort
(returns `null` on failure) and defaults to a 4000ms timeout.

```ts
const provon = new Provon({ apiKey: process.env.PROVON_API_KEY! });

const baseline = await provon.memoryContext({ layer: 'baseline' });
const recall = await provon.memoryContext({ layer: 'recall', query: userPrompt });
if (recall?.context) injectAdditionalContext(recall.context);
```

`recall` defaults to `limit: 8`; `baseline` uses the server's session-start
budget unless you pass `limit`. Pass `projectId` only to select the explicit
`/v1/projects/:projectId/memories/context` twin. Memory management/sync still
uses the [Memory API](../api/memories.md).

## Per-call options

Both `evaluateToolCall` / `evaluate` and `enforceToolCall` / `enforce` accept
`CallOptions`:

```ts
await provon.evaluateToolCall(input, {
  signal: controller.signal, // aborts with code 'aborted'
  timeoutMs: 5000, // overrides client timeout
  headers: { 'x-call': '1' },
  traceId: '0123456789abcdef0123456789abcdef', // x-otel-trace-id
  parentSpanId: '0123456789abcdef', // x-otel-parent-span-id
  recordDecision: false, // per-call override
});
```

`traceId` / `parentSpanId` join the decision span and any model-review spans to
your host trace. Without trace headers, Provon derives one deterministic trace
id per conversation so repeated decisions stay together.

## Result fields

`EvaluateResult` is camelCase. In per-rule audit actions the server returns
`decision: 'allow'` while `wouldBlock`/`wouldAsk` report enforcement; `mode` is
`off` or `enforce` (audit is a per-rule action, not a project mode).

| Field                             | Meaning                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------- |
| `decision`                        | `'allow'`, `'deny'`, or `'ask'`.                                              |
| `allowed`                         | True only when `status === 'completed'` and `decision === 'allow'`.           |
| `denied` / `requiresConfirmation` | Convenience mirrors of `decision`.                                            |
| `reason`                          | Client-safe explanation; never matched text or raw arguments.                 |
| `decisionSource`                  | `'rule'`, `'model'`, `'fallback'`, or `'none'`.                               |
| `evaluationId`                    | Stable evaluation identity for retries/support.                               |
| `cursor`                          | Opaque watermark to echo next call for this `conversationId`.                 |
| `status`                          | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.            |
| `durationMs`                      | Server review time in ms.                                                     |
| `mode`                            | `off` or `enforce`.                                                           |
| `wouldBlock` / `wouldAsk`         | Enforcement-equivalent results.                                               |
| `assessment`                      | `outcome`, `riskLevel`, `userAuthorization`, `pDeny`, `rationale`, or `null`. |
| `rule`                            | Deciding rule (`pluginId`, `action`, ...) or `null`.                          |
| `failure`                         | `{ kind, retryable, message }` or `null`.                                     |
| `notEvaluatedReason`              | Present when `status` is `not_evaluated`.                                     |
| `raw`                             | Original canonical response for forward compatibility.                        |

`not_evaluated` is unchecked, never a completed allow; `enforceToolCall`
applies your fail mode to it.

## Errors and timeouts

Failures reject with a stable-code `ProvonError`:

```ts
import { ProvonError } from '@provon/sdk';

try {
  await provon.evaluateToolCall({ name: 'Bash', conversationId: 'session_123' });
} catch (error) {
  if (error instanceof ProvonError) {
    console.error(error.code, error.status, error.field, error.message);
    // 'timeout' | 'aborted' | 'network_error' | 'invalid_response'
    // | 'invalid_configuration' | a server code such as 'FORBIDDEN'
  }
}
```

Default timeout `8000` ms. A server-side evaluation that finishes with
`status: 'failed'` or `'timed_out'` is returned as a result, not an exception;
use `enforceToolCall` for built-in fail-mode handling.

## Low-level client

`provon.evaluate(envelope)` and `provon.enforce(envelope)` send an already
assembled camelCase envelope unchanged. Prefer `evaluateToolCall` /
`GuardSession` unless you are writing a host adapter.

## Next

<CardGrid columns="2">
  <Card title="Python SDK" icon="terminal" href="./python-sdk.md" desc="The same workflow in Python."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="The same workflow in Go."/>
</CardGrid>
