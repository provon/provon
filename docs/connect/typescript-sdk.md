---
description: Install and use @provon/sdk to evaluate tool calls before execution, enforce allow/deny/ask decisions, and handle timeouts and ProvonError codes.
updated: 2026-12-19
---

# TypeScript SDK

`@provon/sdk` is the official TypeScript client for the Guard API. It runs in Node 18+ and modern browsers via global `fetch`/`AbortController`, with friendly `evaluateToolCall` and raw `evaluate`.

```mermaid
flowchart LR
  A["Friendly input"] --> T["evaluateToolCall()"]
  R["Raw envelope"] --> E["evaluate()"]
  T --> P["POST /v1/guard"]
  E --> P --> O["decision + cursor"]
```

## Install and initialize

```bash
npm install @provon/sdk   # or: pnpm add @provon/sdk
```

One client per project key, reused across calls. The key needs `guard:invoke` (default key includes it); the project is derived from the key.

```ts
import { Provon } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  // baseUrl defaults to 'https://api.provon.dev'
  // baseUrl: 'http://127.0.0.1:3000', // self-hosted / local
  // timeoutMs: 8000, // default; raises ProvonError code 'timeout'
});
```

## Evaluate a tool call

`evaluateToolCall` maps friendly camelCase input to the wire envelope and returns camelCase. Echo `decision.cursor` on the next call for this conversation.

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
let cursor = decision.cursor;

if (decision.decision === 'deny') throw new Error(`Tool blocked: ${decision.reason}`);
if (decision.decision === 'ask') {
  await askUserForConfirmation(decision.reason); // hosts without confirmation must deny
}
// decision.decision === 'allow' — execute the tool.
await runTool();
```

Full evidence set:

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

## Delta mapping

`delta?: { role: 'user' | 'assistant'; content: string; id?: string }[]` carries only entries new since the last `cursor`:

| Friendly entry                   | Wire entry                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| `{ role: 'user', content }`      | `{ kind: 'user', source: 'root_user', text: content }` — authoritative root-user evidence |
| `{ role: 'assistant', content }` | `{ kind: 'assistant', text: content }`                                                    |

Keep `conversationId` stable; the server merges delta with the durable trace window (ingestion required). `tool_call`/`tool_output` history, `parent_agent`/`automation` sources, retained instructions, or compaction flags require raw `evaluate` and the [API envelope](../api/guardrail-evaluation.md).

## Result fields

`EvaluateResult` is camelCase. In `audit` mode the server returns `decision: 'allow'` while `wouldBlock`/`wouldAsk` report enforcement; `not_evaluated` is never an allow.

| Field                     | Meaning                                                                       |
| ------------------------- | ----------------------------------------------------------------------------- |
| `decision`                | `'allow'`, `'deny'`, or `'ask'`.                                              |
| `reason`                  | Client-safe explanation; never matched text or raw arguments.                 |
| `decisionSource`          | `'rule'`, `'model'`, `'fallback'`, or `'none'`.                               |
| `evaluationId`            | Stable evaluation identity for retries/support.                               |
| `cursor`                  | Opaque watermark to echo next call for this `conversationId`.                 |
| `status`                  | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.            |
| `durationMs`              | Server review time in ms.                                                     |
| `mode`                    | `off`, `audit`, or `enforce`.                                                 |
| `wouldBlock` / `wouldAsk` | Enforcement-equivalent results; meaningful in `audit`.                        |
| `assessment`              | `outcome`, `riskLevel`, `userAuthorization`, `pDeny`, `rationale`, or `null`. |
| `rule`                    | Deciding rule (`pluginId`, `action`, ...) or `null`.                          |
| `failure`                 | `{ kind, retryable, message }` or `null`.                                     |
| `notEvaluatedReason`      | Present when `status` is `not_evaluated`.                                     |
| `raw`                     | Original canonical response for forward compatibility.                        |

## Raw envelope

Post an already-built payload unchanged to `evaluate` (the exact `POST /v1/guard` envelope; [limits](../api/guardrail-evaluation.md)):

```ts
const result = await provon.evaluate({
  source: 'dsh',
  conversationId: 'session_123',
  cursor: previousCursor,
  delta: [
    /* only new full wire entries */
  ],
  toolCall: { kind: 'shell', name: 'Bash', arguments: { command: 'ls' } },
});
```

## Errors and timeouts

Failures reject with a stable-code `ProvonError`:

```ts
import { Provon, ProvonError } from '@provon/sdk';
try {
  const result = await provon.evaluateToolCall({ name: 'Bash', arguments: { command: '...' } });
  // enforce result.decision
} catch (error) {
  if (error instanceof ProvonError) {
    console.error(error.code, error.status, error.field, error.message);
    // 'timeout' | 'network_error' | 'invalid_response' | 'invalid_configuration'
    // | a server code such as 'FORBIDDEN'
  }
}
```

Default timeout `8000` ms — set `timeoutMs` above the server review deadline and below your host hook timeout. `401`/`403` carry `UNAUTHORIZED`/`FORBIDDEN` and a missing key must always deny; a resolved `status: 'failed'` still needs explicit handling.

## Troubleshooting

| Symptom                              | Cause                                        | Fix                                               |
| ------------------------------------ | -------------------------------------------- | ------------------------------------------------- |
| `code 'timeout'`                     | `timeoutMs` below review time or slow origin | Raise `timeoutMs`; check the base URL.            |
| `network_error`                      | Unreachable `baseUrl`                        | Verify origin; use the self-hosted URL.           |
| `FORBIDDEN` / `UNAUTHORIZED`         | Bad key or missing `guard:invoke`            | Default-capability key; always deny.              |
| `status: 'failed'` / `not_evaluated` | Server review error                          | Inspect `failure`; fail closed for risky actions. |

Transport failures need an explicit fail mode; installed hooks use `open`/`closed` in [Agent Hooks](./agent-hooks.md).

## Next

<CardGrid columns="3">
  <Card title="Guard API" icon="plug" href="./guard-api.md" desc="The raw HTTP contract and response shape."/>
  <Card title="Python SDK" icon="terminal" href="./python-sdk.md" desc="The same workflow in synchronous Python."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="Dependency-free Go client with contexts."/>
</CardGrid>
