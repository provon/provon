# Provon documentation

Provon is the **decision layer for agents**: guard every model call and tool action with rules,
decision models, or any LLM. Connect through **Agent Hooks**, the **Guard API & SDK**, or the
**DeepSeek Harness plugin**; add one rule; blocks land in **Traces**, and diagnosis clusters
recurring issues into **Findings** you can hand off and verify.

## Start here

| I want to…                                   | Start here                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| Get a working guard loop in ~10 minutes      | [Quickstart](./get-started/quickstart.md)                                     |
| Understand what Provon is and the guard loop | [What Provon does](./get-started/index.md)                                    |
| Follow the in-product setup                  | [Workbench onboarding](./get-started/workbench-onboarding.md)                 |
| Install or self-host                         | [Install](./get-started/install.md) · [Self-hosting](./self-hosting/index.md) |
| Pick an integration                          | [Connect your agent](./connect/index.md)                                      |

## Connect an agent

| Path                                                   | Guide                                                                                                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent hooks (Claude Code, Codex, Cursor, OpenCode, Pi) | [Agent hooks](./connect/agent-hooks.md)                                                                                                       |
| Guard HTTP API (`POST /v1/guardrails/evaluate`)        | [Guard API](./connect/guard-api.md)                                                                                                           |
| TypeScript / Python / Go SDKs                          | [SDK overview](./connect/sdks.md) · [TypeScript](./connect/typescript-sdk.md) · [Python](./connect/python-sdk.md) · [Go](./connect/go-sdk.md) |
| DeepSeek Harness plugin                                | [DSH plugin](./connect/dsh.md)                                                                                                                |
| OpenAI-compatible model endpoint                       | [Model endpoint](./connect/model-endpoint.md)                                                                                                 |
| OTLP / transcript ingest (observe)                     | [OpenTelemetry](./tracing/opentelemetry.md) · [Agent transcripts](./tracing/agent-transcripts.md)                                             |

## Configure and operate

- **Guardrails** — [overview](./guardrails/index.md) · [rule catalog](./guardrails/rules.md) ·
  [sensitive data](./guardrails/sensitive-data.md) · [prompt safety](./guardrails/prompt-safety.md) ·
  [tool governance](./guardrails/tool-governance.md) ·
  [semantic & output](./guardrails/semantic-and-output.md) ·
  [testing & observability](./guardrails/testing-and-observability.md)
- **Traces** — [overview](./tracing/index.md) · [trace model](./tracing/trace-model.md) ·
  [explore](./tracing/explore.md) · [best practices](./tracing/best-practices.md) ·
  [multi-agent](./tracing/multi-agent.md) · [production](./tracing/production.md) ·
  [architecture](./tracing/telemetry-architecture.md)
- **Findings** — [overview](./findings/index.md) · [diagnostic rules](./findings/rules.md) ·
  [repair handoff](./findings/repair-handoff.md) · [troubleshooting](./findings/troubleshooting.md)
- **Models** — [decision models](./models/index.md)
- **CLI** — [overview](./cli/index.md) · [setup hooks](./cli/install-hooks.md) ·
  [commands](./cli/index.md#commands-by-task)
- **API reference** — [API overview](./api/index.md) ·
  [Guardrail Evaluation API](./api/guardrail-evaluation.md) ·
  [authentication](./api/authentication.md)

## The guard loop

```mermaid
flowchart LR
  agent["Your agent"] --> rule["Rule / decision model"]
  rule -->|allow / deny / ask| action["Tool or model action"]
  action --> trace["Trace evidence"]
  trace --> finding["Finding cluster"]
  finding --> repair["Repair in your workflow"]
  repair --> verify["Verify with new traces"]
  verify --> rule
```

| Boundary        | What to expect                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| Agent hooks     | `PreToolUse` decisions guard local tool execution before a tool runs; trace hooks capture the session.               |
| Guard API / SDK | `POST /v1/guardrails/evaluate` returns synchronous allow/deny/ask decisions for your own runtime.                    |
| DSH plugin      | In-process guard decisions plus one trace per DeepSeek Harness turn.                                                 |
| Model endpoint  | The OpenAI-compatible `/gateway/v1/*` applies routing and guardrails to model calls that pass through it.            |
| Advanced ingest | OTLP and transcript capture add evidence; they do not intercept calls or tool execution.                             |
| Findings        | Recurring same-kind issues cluster into one Finding with occurrences. A healthy conversation may produce no Finding. |
| Repair          | Create linked work in your issue tracker. Provon does not edit your repository or apply patches.                     |

## Resolve setup issues

Start with [Troubleshooting](./get-started/troubleshooting.md), the
[Findings troubleshooting](./findings/troubleshooting.md), or the
[Guardrails testing guide](./guardrails/testing-and-observability.md).

For a machine-readable page index, see [`llms.txt`](./llms.txt).
