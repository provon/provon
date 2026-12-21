---
description: Official Provon SDKs — TypeScript (@provon/sdk), Python (provon), and Go (github.com/provon/provon/sdk/go) for guard decisions, session state and decision evidence.
updated: 2026-12-19
---

# SDKs

The official SDKs are the supported programmatic way to connect your own runtime to Provon. Construct one with a project API key (and optional base URL); the project is derived from the key. Use `evaluateToolCall` before a tool runs, or `enforceToolCall` to apply the same fail-mode, action-hash and ask policies as installed agent hooks.

```mermaid
flowchart LR
  A["Your app"] --> B["GuardSession / evaluateToolCall()"]
  A --> C["enforceToolCall()"]
  B --> E["Guard evaluation"]
  C --> E
  E --> D{"allow / deny / ask"}
```

## Pick your language

<CardGrid columns="3">
  <Card title="TypeScript" icon="plug" href="./typescript-sdk.md" desc="@provon/sdk · Node 22+ · npm install @provon/sdk"/>
  <Card title="Python" icon="terminal" href="./python-sdk.md" desc="provon · Python 3.9+, sync + async httpx · pip install provon"/>
  <Card title="Go" icon="cpu" href="./go-sdk.md" desc="github.com/provon/provon/sdk/go · Go 1.22+, standard library only"/>
</CardGrid>

| SDK               | Package                           | Install                                         | Runtime                    |
| ----------------- | --------------------------------- | ----------------------------------------------- | -------------------------- |
| TypeScript / Node | `@provon/sdk`                     | `npm install @provon/sdk`                       | Node 22+                   |
| Python            | `provon`                          | `pip install provon`                            | Python 3.9+ (sync + async) |
| Go                | `github.com/provon/provon/sdk/go` | `go get github.com/provon/provon/sdk/go@latest` | Go 1.22+                   |

## What the SDKs provide

| Capability                                 | What it does                                                                                                                                                                                                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evaluateToolCall(...)`                    | Friendly typed input for every pending tool-call kind, including `mcp`, `network`, `file_write`, `files` and `argumentsTruncated`. Returns a typed result with `allowed`, `denied`, `requiresConfirmation` helpers.                                            |
| `enforceToolCall(...)`                     | Applies the agent-hook safety semantics: `failMode` (`open`/`closed`), always deny on `401`/`403`/`413`, action-hash verification, `not_evaluated`/failed-review handling, cursor-rejection recovery and an ask policy (`deny` by default, optional `return`). |
| `GuardSession`                             | Owns conversation state: cursor, delivered entry ids, retained root instructions and sticky compaction via a pluggable store. Callers can pass the recent transcript window idempotently.                                                                      |
| `evaluate(envelope)` / `enforce(envelope)` | Low-level raw-envelope escape hatch for host adapters that already assemble the wire contract.                                                                                                                                                                 |
| Decision evidence                          | Requests opt into Trace decision recording (`x-provon-record-decision`); pass trace/parent-span headers to join your host trace.                                                                                                                               |
| `memoryContext(...)`                       | Fetches the bounded, pre-framed project memory block for `baseline` or `recall` injection (4s best-effort timeout).                                                                                                                                            |
| Per-call transport                         | Static/per-call headers, `timeoutMs`/timeout override, caller cancellation (TypeScript `AbortSignal`, Go `context.Context`).                                                                                                                                   |

All three SDKs authenticate with `Authorization: Bearer <project_api_key>` and default the base URL to `https://api.provon.dev`; point it at a self-hosted origin otherwise. They cover the **tool-execution boundary** and do not proxy model traffic.

> [!NOTE]
> The SDKs include memory context retrieval for agent-side injection. Memory management and sync still use the [Memory REST API](../api/memories.md) and the file-first `MEMORY.md` loop — see [Memory injection](../memory/injection.md).

## Not writing code?

- Installed coding agents call the same decision contract automatically: [Agent Hooks](./agent-hooks.md).
- Choosing an integration: [Connect your agent](./index.md).
