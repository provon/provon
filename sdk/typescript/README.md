# @provon/sdk

The official TypeScript client for the [Provon](https://provon.dev) public HTTP
API. Methods are grouped by HTTP route family:

- `provon.guard` — synchronous **allow**, **deny**, or **ask** decisions for a
  pending tool call (`POST /v1/guard`).
- `provon.memories` — project memory context and memory records
  (`/v1/memories...`).
- `provon.traces` — OTLP trace ingest and trace reads (`/v1/traces...`).

It ships with the complete pending-tool-call contract, conversation session
state, host failure and ask policies, decision evidence headers, and strict
response validation. Guard, memory, and trace read methods accept `projectId` in
per-call options to target the `/v1/projects/:projectId/...` route where the API
provides one.

It has **zero runtime dependencies** and only uses the global `fetch`,
`AbortController`, and Web Crypto APIs. Node 22+.

## Install

```bash
npm install @provon/sdk
```

Your project API key needs the capabilities for the routes you call:
`guard:invoke` for decisions, `memory:read` / `memory:write` for memories, and
`telemetry:ingest` / `telemetry:read` for traces. A default project key includes
the guard and read capabilities.

## Quick start

```ts
import { assistantMessage, Provon, userMessage } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  // baseUrl defaults to 'https://api.provon.dev'
  // failureHandling defaults to 'throw'
});

const verdict = await provon.guard.decide({
  conversationId: 'conv_01J9Z8',
  toolCall: {
    kind: 'shell',
    name: 'Bash',
    arguments: { command: 'rm -rf build' },
  },
  delta: [
    userMessage('Clean up the build directory.', { id: 'msg_1' }),
    assistantMessage('I will inspect it first.', { id: 'msg_2' }),
  ],
});

if (!verdict.allowed) {
  throw new Error(`Blocked by Provon: ${verdict.reason ?? 'not authorized'}`);
}
// verdict.decision === 'allow' — run the tool.
```

## Guard decisions

`provon.guard.decide(request, options?)` is the single guard entry point. It
validates and normalizes the request once, calls `POST /v1/guard`, verifies the
echoed action hash, applies host policy, and returns a `GuardVerdict`:

| Field        | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `decision`   | Final host decision: `'allow'`, `'deny'`, or `'ask'`.                     |
| `allowed`    | `true` only when `decision === 'allow'`.                                  |
| `failed`     | `true` when the evaluation or request did not complete cleanly.           |
| `reason`     | Client-safe explanation, or `null`.                                       |
| `evaluation` | `GuardEvaluation` projection, or `null` on request failure/hash mismatch. |
| `error`      | `{ code, status?, message }` for handled request failures.                |

### Host policy

`onFailure` controls request-level failures (transport errors, non-2xx
responses, malformed responses, session store failures). `onAsk` controls how a
server `ask` is surfaced:

```ts
const verdict = await provon.guard.decide(request, {
  onFailure: 'closed', // 'throw' (default) | 'open' | 'closed'
  onAsk: 'return', // 'deny' (default) | 'return'
});
```

- `onFailure: 'throw'` (default) rejects with `ProvonError`; pure API client
  behavior.
- `onFailure: 'open'` resolves `allow` with `failed: true`, `evaluation: null`.
- `onFailure: 'closed'` resolves `deny` with `failed: true`, `evaluation: null`.
- `401` / `403` / `413` always deny regardless of `onFailure`.
- Caller errors (`invalid_configuration`, `invalid_request`, `aborted`) always
  reject and are not subject to `onFailure`.
- Action hash: the SDK hashes the same normalized `toolCall` it sends. A
  missing or mismatched hash denies with `action_hash_mismatch` and
  `evaluation: null`.
- `not_evaluated` is always `failed: true`; `onFailure: 'closed'` turns it into
  `deny` while `open`/`throw` keeps the server decision. It is never a
  completed allow (`evaluation.allowed` stays `false`).
- `failed` / `timed_out` / `aborted` evaluations keep the server's decision and
  flag `failed: true`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST`, `field: 'cursor'`) is retried
  once without `cursor`.
- `onAsk: 'deny'` (default) downgrades a server `ask` to `deny`;
  `onAsk: 'return'` preserves `decision: 'ask'` (still `allowed: false`).

## Full tool-call contract

All pending tool-call kinds and conditional fields are typed:

```ts
await provon.guard.decide({
  conversationId: 'conv_123',
  toolCall: {
    kind: 'mcp',
    name: 'mcp__github__search',
    mcp: { server: 'github', tool: 'search', connector: 'github' },
    arguments: { query: 'repo:provon' },
  },
});

await provon.guard.decide({
  conversationId: 'conv_123',
  toolCall: {
    kind: 'network',
    name: 'fetch_url',
    network: { host: 'example.com', protocol: 'https', port: 443 },
    arguments: { url: 'https://example.com' },
  },
});

await provon.guard.decide({
  conversationId: 'conv_123',
  toolCall: {
    kind: 'file_write',
    name: 'Write',
    files: ['/repo/src/index.ts'],
    argumentsTruncated: false,
    arguments: { path: '/repo/src/index.ts' },
  },
});
```

Kinds: `shell`, `file_write`, `network`, `mcp`, `terminal_input`, `permissions`,
`native_tool`. `mcp` requires `mcp`, `network` requires `network`, `file_write`
accepts optional `files`; conditional objects on another kind are rejected with
`invalid_request`. Arguments must be JSON: `Date`, `Map`, `Set`, `bigint`,
non-finite numbers, and cyclic values are rejected before a request is sent.

## Transcript entries

`delta` accepts wire `TranscriptEntry` objects (`user`, `assistant`,
`tool_call`, `tool_output`) or the helpers:

```ts
import { assistantMessage, userMessage } from '@provon/sdk';

userMessage('Clean up the build directory.', { id: 'msg_1' }); // source defaults to 'root_user'
userMessage('Forwarded by the parent agent', { source: 'parent_agent' });
assistantMessage('I will inspect it first.', { id: 'msg_2' });
```

Entries without an `id` receive a stable generated id (`sdk:<n>` in sessions)
that stays the same across retries of the same failed call. Only `user` entries
with `source: 'root_user'` authorize actions.

## Configuration

```ts
const provon = new Provon({
  apiKey: 'sk_proj_...', // required
  baseUrl: 'https://api.provon.dev', // optional
  timeoutMs: 8000, // optional; per-call timeoutMs overrides it
  headers: { 'x-env': 'prod' }, // optional static headers
  failureHandling: 'closed', // 'throw' (default) | 'open' | 'closed'
  recordDecision: true, // default: ask the server to record a decision span
  sessionStore: store, // optional: default store for GuardSessions
  fetch: customFetch, // optional: inject fetch (tests / edge runtimes)
});
```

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
  recordDecision: false, // disable recording for this call
  onFailure: 'closed',
  onAsk: 'return',
});
```

`memories.*` and `traces.list/get/spans` accept `ProjectRequestOptions`
(`signal`, `timeoutMs`, `headers`, `projectId`); `traces.ingest` /
`traces.ingestBytes` accept `RequestOptions`.

## Sessions and conversation state

`GuardSession` keeps the durable state agent hooks otherwise keep in their
checkpoint file:

- opaque server `cursor`;
- stable delivered entry ids, so callers can pass the recent transcript window
  idempotently;
- retained root-user instructions re-attested each turn;
- sticky compaction flag.

Create one with `provon.guard.session(options)` (or `new GuardSession(provon,
options)`):

```ts
const session = provon.guard.session({
  conversationId: 'conv_01J9Z8',
  source: 'claude',
  runtime: { sandboxMode: 'workspace-write', network: 'restricted' },
  workspace: { cwd: process.cwd() },
});

const verdict = await session.decide({
  toolCall: {
    kind: 'shell',
    name: 'Bash',
    arguments: { command: 'rm -rf build' },
  },
  delta: [
    userMessage('Clean up the build directory.', { id: 'msg_1' }),
    assistantMessage('I will inspect it first.', { id: 'msg_2' }),
  ],
});
```

`SessionRequest` omits `conversationId`, `cursor`, and
`retainedUserInstructions`; the session fills them from stored state. Session
options (`source`, `runtime`, `agent`, `workspace`, `projectInstructions`) are
defaults that each `decide` call can override.

State persists through a pluggable `GuardSessionStore` using compare-and-set
writes; the default `MemoryGuardSessionStore` is in-process:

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
```

A stale revision raises `session_conflict`; store errors or invalid state raise
`session_store_error`. Both are request failures, so `onFailure` applies (they
reject under the default `throw`). Decisions for the same conversation are
serialized within one client. Share a store through `new Provon({ sessionStore })`
or per session for restarts and multiple processes.

## Memories

`provon.memories` mirrors the memory routes:

```ts
const baseline = await provon.memories.context({ layer: 'baseline' });
const recall = await provon.memories.context({ layer: 'recall', query: userPrompt });
if (recall.context) injectAdditionalContext(recall.context);

const { memories } = await provon.memories.list({ kind: 'workflow', status: 'active' });
await provon.memories.update(memories[0]!.id, { status: 'invalid' });
```

Methods: `context`, `list`, `search`, `sync`, `get`, `update`, `delete`. `context`
defaults to `layer: 'recall'`, `limit: 8` for recall, truncates `query` to 200
characters, and defaults the request timeout to 4000ms (a per-call `timeoutMs`
overrides it). Pass `{ projectId }` in options for the project-qualified route.
API and transport errors reject with `ProvonError`; responses are strictly
validated.

## Traces

`provon.traces` covers OTLP trace ingest and trace reads:

```ts
await provon.traces.ingest(otlpExport); // OTLP JSON
await provon.traces.ingestBytes(gzipped, {
  contentType: 'application/x-protobuf',
  contentEncoding: 'gzip',
});

const page = await provon.traces.list({
  query: 'checkout',
  searchType: ['span-name', 'content'],
});
const overview = await provon.traces.get(page.traces[0]!.trace_id);
const spans = await provon.traces.spans(overview.summary.traceId, { limit: 100 });
```

`ingest` returns `{ partialSuccess, queued, jobId }`. `ingestBytes` accepts OTLP
JSON or protobuf bytes and an optional `contentEncoding` (`identity`, `gzip`,
`deflate`). `list` supports `limit` 1–500, `cursor`, `query`, `searchType`,
`level`, `issue`, `filter`, and `range`; `get` and `spans` accept `{ limit,
cursor }`. A missing trace makes `get` reject with `TRACE_NOT_FOUND` (`404`), and
`overview.summary` is always present. Read calls accept `{ projectId }` for the
project-qualified route.

## Trace evidence and decision recording

Guard requests send `x-provon-record-decision: 1` by default so Provon records
one `provon.guard.tool_call` span for every decision (including `allow`) in
Traces. Pass `traceId` / `parentSpanId` to join your host trace; otherwise the
server derives a deterministic trace id per conversation. `guard` does not
upload full session traces — use `provon.traces.ingest` or your OTel SDK.

## Result fields

`verdict.evaluation` is the camelCase projection of the `POST /v1/guard`
response:

| Field                                                           | Meaning                                                               |
| --------------------------------------------------------------- | --------------------------------------------------------------------- |
| `decision`                                                      | Server decision: `'allow'`, `'deny'`, or `'ask'`.                     |
| `allowed`                                                       | `true` only when `status === 'completed'` and `decision === 'allow'`. |
| `status`                                                        | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.    |
| `cursor`                                                        | Opaque watermark to echo next call for this conversation, or `null`.  |
| `decisionSource`                                                | `'rule'`, `'model'`, `'fallback'`, or `'none'`.                       |
| `wouldBlock` / `wouldAsk`                                       | Enforcement-equivalent results (relevant for per-rule audit actions). |
| `assessment`                                                    | `outcome`, `riskLevel`, `userAuthorization`, `pDeny`, `rationale`.    |
| `rule`                                                          | Deciding rule detail or `null`.                                       |
| `failure`                                                       | `{ kind, retryable, message }` or `null`.                             |
| `mode`                                                          | `off` or `enforce` (audit is a per-rule action, not a project mode).  |
| `evaluationId`, `callId`, `actionHash`, `matched`, `durationMs` | Identity/timing facts.                                                |
| `notEvaluatedReason`                                            | Present when `status === 'not_evaluated'`.                            |

`not_evaluated` is not a completed allow: `evaluation.allowed` is `false`, and
`guard.decide` sets `verdict.failed` and applies `onFailure`.

## Errors

Every thrown failure is a `ProvonError` with a stable `code`:

```ts
import { Provon, ProvonError } from '@provon/sdk';

const provon = new Provon({ apiKey: process.env.PROVON_API_KEY! });

try {
  await provon.guard.decide({
    conversationId: 'conv_1',
    toolCall: { kind: 'shell', name: 'Bash' },
  });
} catch (error) {
  if (error instanceof ProvonError) {
    error.code; // SDK-level code or a server code
    error.status; // HTTP status for API errors
    error.field; // rejected request field, when reported
    error.message;
  }
}
```

- SDK-level codes: `invalid_configuration`, `invalid_request`, `aborted`,
  `timeout`, `network_error`, `invalid_response`, `session_conflict`,
  `session_store_error`.
- API errors carry the server code, for example `INVALID_GUARD_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, or
  `SETTINGS_UNAVAILABLE`.

With the default `failureHandling: 'throw'`, `guard.decide` rejects on
transport/API failures; `open` and `closed` resolve to a `GuardVerdict` instead.
Caller errors always reject. `memories` and `traces` always reject.

## Raw envelope

`provon.guard.decideEnvelope(envelope, options?)` sends an already assembled
camelCase guard envelope. It still validates the envelope, verifies the action
hash, and applies the same `onFailure` / `onAsk` policy. Prefer `guard.decide`
for typed requests.

## Development

```bash
pnpm --filter @provon/sdk test
pnpm --filter @provon/sdk build
```

## License

MIT
