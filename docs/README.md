# Provon documentation

Provon is the **decision layer for agents**. Put rules in front of every model call and tool
action, get a synchronous `allow` / `deny` / `ask`, and turn what happens next into evidence,
findings, and durable memory.

```mermaid
flowchart LR
  A["Your agent"] -->|"tool or model call"| B{"Provon decision"}
  B -->|"allow"| C["Action runs"]
  B -->|"deny / ask"| D["Stopped or confirmed"]
  C --> E["Trace evidence"]
  D --> E
  E --> F["Findings + memories"]
  F --> G["Fix rules and workflow"]
  G --> B
  F -->|"context next session"| A
```

## Start by goal

| I want to…                                          | Go here                                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Get a working guard loop in ~10 minutes             | [Quickstart](./get-started/quickstart.md)                                                                                            |
| Understand the model before installing              | [What Provon does](./get-started/index.md) · [Core concepts](./get-started/core-concepts.md)                                         |
| Follow the in-product setup                         | [Workbench onboarding](./get-started/workbench-onboarding.md)                                                                        |
| Connect Claude Code, Codex, Cursor, OpenCode, or Pi | [Agent hooks](./connect/agent-hooks.md)                                                                                              |
| Guard my own runtime from code                      | [SDK](./connect/sdks.md) · [TypeScript](./connect/typescript-sdk.md) · [Python](./connect/python-sdk.md) · [Go](./connect/go-sdk.md) |
| Use DeepSeek Harness                                | [DSH plugin](./connect/dsh.md)                                                                                                       |
| Let an agent query traces and findings              | [MCP server](./connect/mcp-server.md)                                                                                                |
| Self-host on Node or Cloudflare                     | [Self-hosting](./self-hosting/index.md) · [Install](./get-started/install.md)                                                        |

## Choose an integration

All blocking paths evaluate the **same project rules** and return the same decision contract.
They differ only in where the decision is enforced.

| Path                                         | Blocks actions?              | Best for                                                 |
| -------------------------------------------- | ---------------------------- | -------------------------------------------------------- |
| [Agent hooks](./connect/agent-hooks.md)      | Yes — before local tools run | Coding agents (Claude Code, Codex, Cursor, OpenCode, Pi) |
| [SDK](./connect/sdks.md)                     | Yes — in your runtime        | Your own app, service, or script                         |
| [DSH plugin](./connect/dsh.md)               | Yes — in process             | DeepSeek Harness profiles                                |
| [OTLP ingestion](./tracing/opentelemetry.md) | No — observe only            | Existing instrumentation, evidence-only                  |
| [MCP server](./connect/mcp-server.md)        | No — read/investigate        | Agents that inspect traces, findings, and rules          |

## Configure and operate

- **Tasks** — [dispatch and review work](./tasks/index.md) ·
  [resume a task that needs you](./tasks/index.md#when-a-task-needs-you)
- **Rules** — one unified surface in **Settings → Rules** with three families:
  [Guardrails](./guardrails/index.md) (synchronous actions),
  [Checks](./checks/index.md) (analysis of recorded runs), and
  [Memory](./memory/index.md) (what the project remembers).
- **Guardrails** — [overview](./guardrails/index.md) · [rule catalog](./guardrails/rules.md) ·
  [sensitive data](./guardrails/sensitive-data.md) · [prompt safety](./guardrails/prompt-safety.md) ·
  [tool governance](./guardrails/tool-governance.md) ·
  [semantic & output](./guardrails/semantic-and-output.md) ·
  [testing](./guardrails/testing-and-observability.md)
- **Traces** — [overview](./tracing/index.md) · [trace model](./tracing/trace-model.md) ·
  [explore](./tracing/explore.md) · [OpenTelemetry](./tracing/opentelemetry.md)
- **Checks** — [overview](./checks/index.md) · [rule catalog](./checks/rules.md) ·
  [troubleshooting](./checks/troubleshooting.md) · [Checks API](./api/checks.md)
- **Findings** — [overview](./findings/index.md) · [repair handoff](./findings/repair-handoff.md)
- **Memory** — [overview](./memory/index.md) · [memory rules](./memory/rules.md) ·
  [agent injection](./memory/injection.md) · [Memory API](./api/memories.md)
- **CLI** — [overview](./cli/index.md) · [hook setup](./cli/install-hooks.md) ·
  [commands by task](./cli/index.md#commands-by-task)
- **API reference** — [overview](./api/index.md) · [authentication](./api/authentication.md) ·
  [Guardrail Evaluation](./api/guardrail-evaluation.md) · [Memory](./api/memories.md)
- **Self-hosting** — [architecture](./self-hosting/architecture.md) ·
  [Node.js](./self-hosting/node.md) · [Cloudflare](./self-hosting/cloudflare.md) ·
  [configuration](./self-hosting/configuration.md) · [operations](./self-hosting/operations.md)

## When something goes wrong

Start with the [setup troubleshooting](./get-started/troubleshooting.md),
[Checks troubleshooting](./checks/troubleshooting.md),
[Findings troubleshooting](./findings/troubleshooting.md), or the
[guardrail testing guide](./guardrails/testing-and-observability.md).

For a machine-readable index of every page, see [`llms.txt`](./llms.txt).
