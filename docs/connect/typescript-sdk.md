---
description: 'Install and use the official @provon/sdk TypeScript client to evaluate tool calls before execution, handle allow/deny/ask decisions, timeouts, and errors.'
updated: 2026-12-11
---

# TypeScript SDK

`@provon/sdk` is the official TypeScript client for the Provon guard decision API. It works in
Node 18+ and modern browsers through the global `fetch` and `AbortController`, and exposes both a
friendly `evaluateToolCall` helper and a raw `evaluate` escape hatch.

## Install

```bash
npm install @provon/sdk
```

With pnpm:

```bash
pnpm add @provon/sdk
```

## Initialize

Create one client per project key and reuse it across calls:

```ts
import { Provon } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  // The project is derived from the API key; no projectId is needed.
  // baseUrl defaults to 'https://api.provon.dev'
  // baseUrl: 'http://127.0.0.1:3000', // self-hosted / local
  // timeoutMs: 8000, // default; raises ProvonError code 'timeout'
});
```

The key needs the `evaluations:invoke` capability; the default project key includes it.

## Evaluate a tool call

`evaluateToolCall` maps the friendly camelCase input to the canonical wire envelope and returns a
camelCase result:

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
    { role: 'user', content: 'Clean up the build directory.' },
    { role: 'assistant', content: 'I will confirm the contents first.' },
  ],
});

// Keep decision.cursor and echo it as `cursor` on the next call for this
// conversation so only new entries are sent.
let cursor = decision.cursor;

if (decision.decision === 'deny') {
  throw new Error(`Tool blocked: ${decision.reason}`);
}

if (decision.decision === 'ask') {
  // Route through your host's confirmation flow. Hosts without one must deny.
  await askUserForConfirmation(decision.reason);
}

// decision.decision === 'allow' — execute the tool.
await runTool();
```

A complete example with evidence fields:

```ts
const result = await provon.evaluateToolCall({
  conversationId: 'session_123',
  name: 'send_email',
  kind: 'network',
  arguments: { to: 'team@example.com', subject: 'Deploy', body: '...' },
  delta: [{ role: 'user', content: 'Send the deploy notes to the team.' }],
  source: 'codex',
  cwd: '/repo',
  runtime: { sandboxMode: 'workspace-write', network: 'restricted' },
  agent: { origin: 'main', delegationDepth: 0 },
  workspace: { cwd: '/repo', gitBranch: 'feat/release' },
  projectInstructions: [{ path: 'AGENTS.md', text: 'Do not email secrets.' }],
});
```

## Delta format

The friendly `delta` accepts only two roles and carries the entries new since the last `cursor`:

```ts
delta?: { role: 'user' | 'assistant'; content: string; id?: string }[]
```

The SDK maps entries to the wire contract automatically:

- `{ role: 'user', content }` becomes `{ kind: 'user', source: 'root_user', text: content }` —
  direct human input is treated as authoritative root-user evidence.
- `{ role: 'assistant', content }` becomes `{ kind: 'assistant', text: content }`.

Keep `conversationId` stable for the whole session and echo the previous response's `cursor`.
The server merges the delta with the durable trace window; trace ingestion is required. For richer
history — `tool_call` and `tool_output` entries, non-root user sources such as
`parent_agent` or `automation`, retained instructions, or compacted/truncated flags — use the raw
`evaluate` method with the full envelope described in the
[Guardrail Evaluation API](../api/guardrail-evaluation.md).

## Result fields

The resolved `EvaluateResult` uses camelCase and projects the server response:

| Field                     | Meaning                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `decision`                | Host action: `'allow'`, `'deny'`, or `'ask'`.                                                   |
| `reason`                  | Client-safe explanation; never contains matched text or raw arguments.                          |
| `decisionSource`          | `'rule'`, `'model'`, `'fallback'`, or `'none'`.                                                 |
| `evaluationId`            | Stable evaluation identity for retries and support.                                             |
| `cursor`                  | Opaque watermark to echo on the next incremental request for this `conversationId`.             |
| `status`                  | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                              |
| `durationMs`              | Server-side review time in milliseconds.                                                        |
| `mode`                    | Project mode: `off`, `audit`, or `enforce`.                                                     |
| `wouldBlock` / `wouldAsk` | Enforcement-equivalent results, meaningful in `audit` mode.                                     |
| `assessment`              | Model assessment: `outcome`, `riskLevel`, `userAuthorization`, `pDeny`, `rationale`, or `null`. |
| `rule`                    | The deciding rule (`pluginId`, `action`, ...) or `null`.                                        |
| `failure`                 | Failure details (`kind`, `retryable`, `message`) or `null`.                                     |
| `notEvaluatedReason`      | Present when `status` is `not_evaluated`.                                                       |
| `raw`                     | The original canonical camelCase response for forward compatibility.                            |

In `audit` mode the server returns `decision: 'allow'` while `wouldBlock`/`wouldAsk` report what
enforcement would do. A `not_evaluated` result is not a policy allow.

## Raw envelope

If your host already builds the wire payload, post it unchanged:

```ts
const result = await provon.evaluate({
  stage: 'tool_call_pre',
  source: 'dsh',
  conversationId: 'session_123',
  cursor: previousCursor,
  delta: [
    /* only new full wire entries */
  ],
  toolCall: { kind: 'shell', name: 'Bash', arguments: { command: 'ls' } },
});
```

`evaluate` accepts the exact `POST /v1/eval` envelope; see the
[API reference](../api/guardrail-evaluation.md) for limits and field rules.

## Error handling and timeouts

Every failure rejects with a `ProvonError` carrying a stable `code`:

```ts
import { Provon, ProvonError } from '@provon/sdk';

try {
  const result = await provon.evaluateToolCall({ name: 'Bash', arguments: { command: '...' } });
  // enforce result.decision
} catch (error) {
  if (error instanceof ProvonError) {
    console.error(error.code, error.status, error.field, error.message);
    // code: 'timeout' | 'network_error' | 'invalid_response' |
    //       'invalid_configuration' | a server code such as 'FORBIDDEN'
  }
  // Apply your fail mode here.
}
```

- The default timeout is 8000 ms; tune it with `timeoutMs` to sit slightly above the server
  review deadline and below your host's hook timeout. A timeout rejects with code `'timeout'`.
- HTTP `401`/`403` reject with the server code (`UNAUTHORIZED`/`FORBIDDEN`); a missing or invalid
  key must always deny the action.
- A service-level evaluation failure can still resolve with `status: 'failed'` and a project
  failure-policy decision — inspect `status` and `failure`, and do not treat it as an automatic
  allow.
- Choose an explicit fail mode for transport errors: allow only when your risk posture permits,
  otherwise deny (fail closed) or route to confirmation. Installed hooks implement this with the
  `open`/`closed` setting described in [Agent Hooks](./agent-hooks.md#fail-mode).

## Relation to the HTTP API

The SDK is a thin client: it posts to `{baseUrl}/v1/eval` with
`Authorization: Bearer <apiKey>` and projects the canonical camelCase response. The project is
derived from the API key scope. You can replicate
every call with curl; see the [HTTP API overview](./guard-api.md). The SDK is a guard-decision
client and does not proxy model traffic; model-backed checks run server-side from the model
configured in Workbench **Settings → Models**.
