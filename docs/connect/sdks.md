---
description: Official Provon SDKs for the guard decision API — TypeScript (@provon/sdk), Python (provon), and Go (github.com/provon/provon/sdk/go).
updated: 2026-12-19
---

# SDKs

The SDKs are typed clients for `POST /v1/guard`. Construct one with a project API key (and optional base URL); the project is derived from the key. Call `evaluateToolCall` before a tool runs and enforce `allow`, `deny`, or `ask`.

```mermaid
flowchart LR
  A["Your app"] --> B["evaluateToolCall()"]
  A --> C["evaluate(envelope)"]
  B --> E["POST /v1/guard"]
  C --> E
  E --> D{"allow / deny / ask"}
```

## Pick your language

<CardGrid columns="3">
  <Card title="TypeScript" icon="plug" href="./typescript-sdk.md" desc="@provon/sdk · Node 18+ and browsers with fetch · npm install @provon/sdk"/>
  <Card title="Python" icon="terminal" href="./python-sdk.md" desc="provon · Python 3.9+, synchronous httpx · pip install provon"/>
  <Card title="Go" icon="cpu" href="./go-sdk.md" desc="github.com/provon/provon/sdk/go · Go 1.22+, standard library only"/>
</CardGrid>

| SDK               | Package                           | Install                                         | Runtime                         |
| ----------------- | --------------------------------- | ----------------------------------------------- | ------------------------------- |
| TypeScript / Node | `@provon/sdk`                     | `npm install @provon/sdk`                       | Node 18+, browsers with `fetch` |
| Python            | `provon`                          | `pip install provon`                            | Python 3.9+                     |
| Go                | `github.com/provon/provon/sdk/go` | `go get github.com/provon/provon/sdk/go@latest` | Go 1.22+                        |

## Two methods, one endpoint

| Method                  | Use when                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `evaluateToolCall(...)` | Friendly workflow: stable `conversationId`, tool `name` / `kind` / `arguments`, and incremental `delta` of simple `{ role, content }` entries. Echo the returned `cursor` next call. |
| `evaluate(envelope)`    | Raw, fully assembled camelCase envelope for host adapters that already speak the [Guardrail Evaluation API](../api/guardrail-evaluation.md) contract.                                |

All three SDKs authenticate with `Authorization: Bearer <project_api_key>` and default the base URL to `https://api.provon.dev`; point it at a self-hosted origin otherwise. They cover the **tool-execution boundary** only and do not proxy model traffic.

> [!NOTE]
> The SDKs do not include memory methods. Search and manage memories through the [Memory REST API](../api/memories.md), or let agents retrieve them with the MCP `search_memories` tool — see [Memory injection](../memory/injection.md).

## Not writing code?

- curl and raw HTTP: [Guard API](./guard-api.md).
- Installed coding agents call the same endpoint automatically: [Agent Hooks](./agent-hooks.md).
- Choosing an integration: [Connect your agent](./index.md).
