---
description: 'Official Provon SDKs for the guard decision API: TypeScript (@provon/sdk), Python (provon), and Go (github.com/provon/provon/sdk/go).'
updated: 2026-12-12
---

# SDKs

The Provon SDKs are typed clients for the guard decision endpoint
`POST /v1/guard`. They authenticate with a project API key, and the project is derived from that
key's scope, so constructors take only the API key (and optional base URL). They let your own
application or agent runtime ask Provon for an
`allow`, `deny`, or `ask` decision before a tool call executes, without hand-building the wire
envelope.

| SDK               | Package                           | Guide                                   | Runtime                         |
| ----------------- | --------------------------------- | --------------------------------------- | ------------------------------- |
| TypeScript / Node | `@provon/sdk`                     | [TypeScript guide](./typescript-sdk.md) | Node 18+, browsers with `fetch` |
| Python            | `provon`                          | [Python guide](./python-sdk.md)         | Python 3.9+                     |
| Go                | `github.com/provon/provon/sdk/go` | [Go guide](./go-sdk.md)                 | Go 1.22+                        |

All three SDKs expose the same two methods:

- `evaluateToolCall(...)` — the friendly workflow: stable `conversationId`, tool name, kind,
  arguments, and an incremental `delta` of simple `{ role, content }` entries; echo the returned
  `cursor` on the next call.
- `evaluate(envelope)` — the raw, fully assembled camelCase request envelope for host adapters that
  already speak the [Guardrail Evaluation API](../api/guardrail-evaluation.md) wire contract.

All authenticate with `Authorization: Bearer <project_api_key>` and default the base URL to
`https://api.provon.dev`; point the base URL at a self-hosted origin when needed. The SDKs cover the
**tool-execution boundary** and are guard-decision clients; they do not proxy model traffic.

## Which integration entry is this?

The SDKs are the typed usage of the **API & SDK** entry in
[Choose an integration](./index.md). Installed coding-agent hooks use the
same endpoint automatically — see [Agent Hooks](./agent-hooks.md).
