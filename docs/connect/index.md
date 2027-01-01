---
description: Choose how to connect an agent to Provon — Agent Hooks, SDK, DSH plugin, OTLP, or MCP — all on the same decision contract.
updated: 2026-12-19
---

# Connect your agent

Pick one integration to start. Every **blocking** path evaluates the same organization rules and
returns `allow`, `deny`, or `ask`; you can add more surfaces later without migrating anything.

```mermaid
flowchart TD
  Q{"What do you need?"}
  Q -->|"Block tools in a coding agent"| H["Agent Hooks"]
  Q -->|"Decisions inside my own runtime"| S["SDK"]
  Q -->|"DeepSeek Harness"| D["DSH plugin"]
  Q -->|"Only collect evidence"| O["OpenTelemetry"]
  Q -->|"Let an agent inspect Provon"| M["MCP server"]
  H --> C["Same organization rules + decision contract"]
  S --> C
  D --> C
```

## Compare the paths

<CardGrid columns="3">
  <Card title="Agent Hooks" icon="terminal" href="./agent-hooks.md" desc="Claude Code, Codex, Cursor, OpenCode, Pi. Synchronous PreToolUse block plus session capture."/>
  <Card title="SDK" icon="plug" href="./sdks.md" desc="TypeScript, Python, and Go SDKs. Guard decisions from your own runtime."/>
  <Card title="DSH plugin" icon="cpu" href="./dsh.md" desc="In-process decisions and one trace per DeepSeek Harness turn."/>
  <Card title="OpenTelemetry" icon="route" href="../tracing/opentelemetry.md" desc="Passive evidence ingestion. Observes, never blocks."/>
  <Card title="MCP server" icon="book-open" href="./mcp-server.md" desc="Read traces, guides context, and guardrails from any MCP client."/>
</CardGrid>

All blocking paths need an API key — an organization key connecting the whole organization, or a
project-scoped key restricted to one project — with `guard:invoke` (the default key includes it).
Connected agents (interactive hooks and the DSH plugin) belong to the organization and can run
tasks in any project of it; a session's project comes from the dispatched task. SDK callers pass a
project id or rely on their project-scoped key. **Organization Settings → Agents** shows the
connected agents and their computers as reported by Provon Desktop. In Provon Desktop, choose
**Connect agents** to open **Agents on This Computer** and manage the local integrations.
The [Workbench onboarding](../get-started/workbench-onboarding.md) generates the key and
walks through the integration choices.

## Decision guide

| Situation                                                                          | Start with                                                                        |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| I use Claude Code, Codex, Cursor, OpenCode, or Pi and want blocks before tools run | [Agent Hooks](./agent-hooks.md)                                                   |
| I want guard decisions in my own code                                              | [TypeScript](./typescript-sdk.md) · [Python](./python-sdk.md) · [Go](./go-sdk.md) |
| I run DeepSeek Harness                                                             | [DSH plugin](./dsh.md)                                                            |
| I already emit OTLP and only want evidence                                         | [OpenTelemetry](../tracing/opentelemetry.md)                                      |
| I want my coding agent to query past incidents                                     | [MCP server](./mcp-server.md)                                                     |

## How the blocking paths differ

|                      | Agent Hooks                              | SDK                                                                   | DSH plugin                  |
| -------------------- | ---------------------------------------- | --------------------------------------------------------------------- | --------------------------- |
| Enforcement point    | Host `PreToolUse` event                  | Your code around the action                                           | In-process cordis hook      |
| Setup                | `provon hook install`                    | Install an SDK                                                        | `provon plugin install dsh` |
| Conversation context | Delta entries + server trace window      | `GuardSession` (cursor + delta)                                       | Full in-process context     |
| Trace capture        | Bundled evidence hooks                   | Decision spans recorded by guard; send OTLP for full session evidence | One trace per turn          |
| Memory injection     | Session-start context on supported hosts | Fetch `/memories/context` yourself                                    | Built-in `agent/pre-step`   |
| Fail mode            | `open` (default) or `closed`             | Client timeout / your policy                                          | `observe` / `protect`       |

> [!NOTE]
> Model-backed checks (semantic policies, content review, decision models) run server-side with the
> model configured in **Organization Settings → Models**. They execute as part of a guard evaluation and cannot
> see local tool execution that never enters the envelope. Pair hooks or the SDK with
> model-backed checks when agents run tools locally.

## After you connect

1. [Add your first rule](../get-started/quickstart.md) — one deterministic term block, no provider key.
2. Run one representative agent action.
3. Check [Traces](../tracing/index.md) for the decision, then [Memory](../memory/index.md) for what
   was learned.

## Troubleshooting

| Symptom                | Likely cause                                                               | Fix                                                                  |
| ---------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Hook/SDK returns `403` | Key lacks `guard:invoke`, or hook not trusted                              | Default-capability key; re-run install; trust the hook.              |
| Hook denies everything | Broad Block rule or fail `closed` during outage                            | Set the rule to Log; check the API origin.                           |
| SDK timeouts           | Unreachable `baseUrl` or timeout below review deadline                     | Check network/origin; raise timeout; set an explicit fail mode.      |
| No trace after a run   | Evidence companion missing, interactive session (no project), or wrong key | Run a dispatched task; re-run `provon hook install`; verify the key. |
