---
description: Install and use @provon/sdk — the official TypeScript client for Provon guard decisions, organization/project memories, and trace ingest/reads, with GuardSession, host failure/ask policies, and decision evidence.
updated: 2026-12-24
---

# TypeScript SDK

`@provon/sdk` is the official TypeScript client for the Provon public HTTP API.
It runs on Node 22+ via global `fetch`/`AbortController`/Web Crypto and has zero
runtime dependencies. Methods are grouped by HTTP route family:
`provon.guard`, `provon.memories`, and `provon.traces`; pass `projectId` in
per-call options to target the `/v1/projects/:projectId/...` twin where the API
provides one. (Browser callers must proxy through your own server rather than
exposing an API key in browser code.)

```mermaid
flowchart LR
  A["Tool call + transcript"] --> G["provon.guard.decide / GuardSession"]
  G --> E["POST /v1/guard"]
  E --> V["GuardVerdict"]
  V --> D{"allow / deny / ask"}
  M["provon.memories.*"] --> MC["/v1/memories/*"]
  T["provon.traces.*"] --> TC["/v1/traces/*"]
```

## Install and initialize

```bash
npm install @provon/sdk   # or: pnpm add @provon/sdk
```

One client per API key, reused across calls. The key needs the capabilities
for the routes you call: `guard:invoke` for decisions, `memory:read` /
`memory:write` for memories, and `telemetry:ingest` / `telemetry:read` for
traces. A project-scoped key derives its project automatically. An organization
API key reaches every project in the organization: pass `projectId` per call to
use the project-qualified route (required for memories/traces and project
attribution). Calling `guard.decide` without `projectId` posts `/v1/guard`
without a project and evaluates organization rules only — model review and
project trace attribution are skipped.

```ts
import { Provon } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  // baseUrl defaults to 'https://api.provon.dev'
  // baseUrl: 'http://127.0.0.1:3000', // self-hosted / local
  // timeoutMs: 8000, // default; per-call timeoutMs overrides it
  // headers: { 'x-env': 'prod' }, // static headers
  // failureHandling: 'throw', // 'throw' (default) | 'open' | 'closed'
  // recordDecision: true, // default: record a Trace decision span per evaluation
  // sessionStore: store, // optional: default store for GuardSessions
});
```

## Guard decisions

`provon.guard.decide(request, options?)` maps a typed `GuardRequest` to the wire
envelope and returns a `GuardVerdict`. It is the single guard entry point:
validation, action-hash verification, failure handling and the ask policy all
happen here.

```ts
import { assistantMessage, Provon, userMessage } from '@provon/sdk';

const provon = new Provon({ apiKey: process.env.PROVON_API_KEY! });

const verdict = await provon.guard.decide({
  conversationId: 'session_123',
  toolCall: {
    name: 'Bash',
    kind: 'shell',
    arguments: { command: 'rm -rf build' },
    callId: 'call_2',
    cwd: '/repo',
    justification: 'The user asked to clean the build directory.',
  },
  delta: [
    userMessage('Clean up the build directory.', { id: 'msg_1' }),
    assistantMessage('I will confirm the contents first.', { id: 'msg_2' }),
  ],
});

if (!verdict.allowed) {
  throw new Error(verdict.reason ?? 'Blocked by Provon');
}
```

`verdict` always carries `decision`, `allowed`, `failed`, `reason`,
`evaluation` and `error`. `evaluation` is `null` on a handled request failure or
an action-hash mismatch.

All pending tool-call kinds and conditional fields are typed:

| Kind                                                       | Required target fields                                |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| `shell` / `terminal_input` / `permissions` / `native_tool` | —                                                     |
| `mcp`                                                      | `mcp: { server, tool?, connector? }`                  |
| `network`                                                  | `network: { host, protocol?, port?, triggerCallId? }` |
| `file_write`                                               | optional `files: string[]`                            |

Set `argumentsTruncated: true` when you truncated arguments before sending.
Conditional objects placed on another kind are rejected with
`invalid_request`, and arguments must be JSON (`Date`, `Map`, `Set`, `bigint`,
non-finite numbers and cycles are rejected before a request is sent).

```ts
await provon.guard.decide({
  conversationId: 'session_123',
  toolCall: {
    name: 'mcp__github__search',
    kind: 'mcp',
    mcp: { server: 'github', tool: 'search', connector: 'github' },
    arguments: { query: 'repo:provon' },
  },
});
```

## Host policy: failure handling and ask

`onFailure` controls request-level failures (transport errors, non-2xx
responses, malformed responses, session store failures); `onAsk` controls how a
server `ask` is surfaced.

```ts
const verdict = await provon.guard.decide(request, {
  onFailure: 'closed', // override client failureHandling
  onAsk: 'return', // 'deny' default; 'return' keeps decision: 'ask'
});
```

| Setting                    | Values                    | Behavior                                                |
| -------------------------- | ------------------------- | ------------------------------------------------------- |
| `failureHandling` (client) | `'throw'` (default)       | Reject with `ProvonError` on transport/API failure      |
|                            | `'open'`                  | Resolve `allow` with `failed: true`, `evaluation: null` |
|                            | `'closed'`                | Resolve `deny` with `failed: true`, `evaluation: null`  |
| `onFailure` (per call)     | same as `failureHandling` | Overrides the client default for one call               |
| `onAsk` (per call)         | `'deny'` (default)        | Downgrade server `ask` to `deny`                        |
|                            | `'return'`                | Keep `decision: 'ask'` (still `allowed: false`)         |

Key rules:

- `401` / `403` / `413` always deny regardless of `onFailure`.
- Caller errors (`invalid_configuration`, `invalid_request`, `aborted`) always
  reject and are not subject to `onFailure`.
- The echoed `actionHash` is verified against the action you sent; a missing or
  mismatched hash denies with `action_hash_mismatch` and `evaluation: null`.
- `not_evaluated` is always `failed: true`; `onFailure: 'closed'` turns it into
  `deny` while `open`/`throw` keeps the server decision. It is never a completed
  allow.
- `failed` / `timed_out` / `aborted` evaluations honor the server decision while
  setting `failed: true`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST`, `field: 'cursor'`) is retried
  once without it.

## Sessions and conversation state

`provon.guard.session(options)` returns a `GuardSession` bound to the same
client runtime and default store; `new GuardSession(provon, options)` is
equivalent. It owns the state agent hooks otherwise persist in a checkpoint
file: the opaque cursor, delivered entry ids, retained root-user instructions
and sticky compaction flag. Pass the recent transcript window with stable ids;
already-delivered entries are skipped automatically.

```ts
import { userMessage } from '@provon/sdk';

const session = provon.guard.session({
  conversationId: 'session_123',
  source: 'claude',
  runtime: { sandboxMode: 'workspace-write', network: 'restricted' },
  workspace: { cwd: '/repo', gitBranch: 'main' },
});

const verdict = await session.decide({
  toolCall: { name: 'Bash', kind: 'shell', arguments: { command: 'rm -rf build' } },
  delta: [userMessage('Clean up the build directory.', { id: 'msg_1' })],
});
```

`SessionRequest` omits `conversationId`, `cursor` and
`retainedUserInstructions`; the session fills them from stored state. Session
options (`source`, `runtime`, `agent`, `workspace`, `projectInstructions`) are
defaults that each `decide` call can override.

`delta` accepts wire `TranscriptEntry` entries (`user`, `assistant`, `tool_call`,
`tool_output`) or the `userMessage` / `assistantMessage` helpers. Entries
without an `id` receive a stable generated id (`sdk:<n>` in sessions) that stays
the same when the same failed call is retried. Only `user` entries with
`source: 'root_user'` authorize actions.

State persists through a pluggable `GuardSessionStore` with compare-and-set
writes. The default is `MemoryGuardSessionStore` (in-process); for restarts or
multi-process runtimes, back it with disk, Redis, or your database:

```ts
import type { GuardSessionStore } from '@provon/sdk';

const store: GuardSessionStore = {
  async load(conversationId) {
    // return { revision, state } or null
    return redis.getJson(`provon:session:${conversationId}`);
  },
  async save(conversationId, state, expectedRevision) {
    // return true only when the stored revision still equals expectedRevision;
    // expectedRevision is null on first create
    return redis.compareAndSet(`provon:session:${conversationId}`, state, expectedRevision);
  },
};

const session = provon.guard.session({ conversationId: 'session_123', store });
```

A stale revision raises `session_conflict`; store errors or invalid state raise
`session_store_error`. Both are request failures, so `onFailure` applies (they
reject under the default `throw`). Decisions for the same conversation are
serialized within one client.

## Memories

`provon.memories` mirrors the [Memory API](../api/memories.md):

```ts
const context = await provon.memories.context({ limit: 40 });
if (context.context) injectAdditionalContext(context.context);

const { memories } = await provon.memories.list({ status: 'active' });
const created = await provon.memories.create({
  content: 'Run pnpm release after CI is green.',
});
await provon.memories.update(created.id, { status: 'archived' });
```

| Method                           | HTTP route                 |
| -------------------------------- | -------------------------- |
| `context(request?, options?)`    | `GET /v1/memories/context` |
| `list(request?, options?)`       | `GET /v1/memories`         |
| `create(request, options?)`      | `POST /v1/memories`        |
| `get(memoryId, options?)`        | `GET /v1/memories/:id`     |
| `update(memoryId, patch, opts?)` | `PATCH /v1/memories/:id`   |
| `delete(memoryId, options?)`     | `DELETE /v1/memories/:id`  |

`context` accepts an optional `limit` and defaults the request timeout to 4000ms (a per-call
`timeoutMs` overrides it). It returns `{ context, memories }` and rejects with
`ProvonError` on API or transport failures instead of swallowing them. Pass
`{ projectId }` in options for the project-qualified route.

## Traces

`provon.traces` covers `POST /v1/traces` and the trace read routes:

```ts
const result = await provon.traces.ingest(otlpExport); // OTLP JSON: { partialSuccess, queued, jobId }
await provon.traces.ingestBytes(bytes, {
  contentType: 'application/x-protobuf',
  contentEncoding: 'gzip',
});

const page = await provon.traces.list({
  query: 'checkout',
  searchType: ['span-name', 'content'],
  level: 'error',
});
const overview = await provon.traces.get(page.traces[0]!.trace_id, { limit: 50 });
const spans = await provon.traces.spans(page.traces[0]!.trace_id, { limit: 100 });
```

- `ingest(request, options?)` posts an OTLP JSON export.
- `ingestBytes(body, { contentType, contentEncoding? })` posts pre-encoded OTLP
  JSON or protobuf bytes (`identity`, `gzip`, or `deflate`).
- `list(request?, options?)` supports `limit` 1–500, `cursor`, `query`,
  `searchType`, `level`, `issue`, `filter` and `range`; `searchType` and `level`
  accept a single value or an array.
- `get(traceId, request?, options?)` returns the trace overview (`summary` is always present); a
  missing trace rejects with `TRACE_NOT_FOUND` (`404`);
  `spans(traceId, request?, options?)` returns normalized spans with pagination.

Read calls accept `{ projectId }` for `/v1/projects/:projectId/traces/...`.
`ingest` always uses the key-derived `/v1/traces` route.

## Per-call options

`GuardOptions` accept `CallOptions` plus `onAsk` / `onFailure`:

```ts
await provon.guard.decide(request, {
  signal: controller.signal, // aborts with code 'aborted'
  timeoutMs: 5000, // overrides client timeout
  headers: { 'x-call': '1' },
  projectId: 'proj_123', // /v1/projects/:projectId/guard
  traceId: '0123456789abcdef0123456789abcdef', // x-otel-trace-id
  parentSpanId: '0123456789abcdef', // x-otel-parent-span-id
  recordDecision: false, // per-call override
  onFailure: 'closed',
  onAsk: 'return',
});
```

`memories.*` and `traces.list/get/spans` accept `ProjectRequestOptions`
(`signal`, `timeoutMs`, `headers`, `projectId`); `traces.ingest*` accept
`RequestOptions`.

`traceId` / `parentSpanId` join the decision span and any model-review spans to
your host trace. Without trace headers, Provon derives one deterministic trace id
per conversation so repeated decisions stay together.

## Result fields

`verdict.evaluation` is the camelCase projection of the server response; `null`
when a request failure or hash mismatch left the decision unverified. In
per-rule audit actions the server returns `decision: 'allow'` while
`wouldBlock`/`wouldAsk` report enforcement; `mode` is `off` or `enforce` (audit
is a per-rule action, not a project mode).

| Field                             | Meaning                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------- |
| `decision`                        | Server decision: `'allow'`, `'deny'`, or `'ask'`.                             |
| `allowed`                         | True only when `status === 'completed'` and `decision === 'allow'`.           |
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
| `callId`, `actionHash`, `matched` | Identity facts.                                                               |

`not_evaluated` is unchecked, never a completed allow: `evaluation.allowed` is
`false`, `verdict.failed` is `true`, `onFailure: 'closed'` turns it into `deny`,
and otherwise the server decision is kept.

## Errors and timeouts

Failures reject with a stable-code `ProvonError`:

```ts
import { Provon, ProvonError } from '@provon/sdk';

const provon = new Provon({ apiKey: process.env.PROVON_API_KEY! });

try {
  await provon.guard.decide({
    conversationId: 'session_123',
    toolCall: { name: 'Bash', kind: 'shell' },
  });
} catch (error) {
  if (error instanceof ProvonError) {
    console.error(error.code, error.status, error.field, error.message);
    // SDK-level: 'invalid_configuration' | 'invalid_request' | 'aborted'
    // | 'timeout' | 'network_error' | 'invalid_response'
    // | 'session_conflict' | 'session_store_error'
    // API errors: a server code such as 'INVALID_GUARD_REQUEST' or 'FORBIDDEN'
  }
}
```

Default timeout `8000` ms. With the default `failureHandling: 'throw'`, guard
transport/API failures reject; `open` and `closed` resolve to a `GuardVerdict`
instead. A server-side evaluation that finishes with `status: 'failed'` or
`'timed_out'` is a 200 response and resolves as an evaluation with
`verdict.failed: true`. `memories` and `traces` always reject on failure.

## Raw envelope

`provon.guard.decideEnvelope(envelope, options?)` sends an already assembled
camelCase guard envelope. It still validates the envelope, verifies the action
hash, and applies the same `onFailure` / `onAsk` policy. Prefer `guard.decide`
unless you are writing a host adapter.

## Next

<CardGrid columns="2">
  <Card title="Python SDK" icon="terminal" href="./python-sdk.md" desc="The same workflow in Python."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="The same workflow in Go."/>
</CardGrid>
