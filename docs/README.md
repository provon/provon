# Provon documentation

Provon is the open-source Agent Security Gateway that enforces your policies on model calls and
tool actions. Route traffic through the AI Gateway, inspect agent traces, and turn supported
failures into reviewable Findings. Your team decides how to fix the agent and verifies the change
against new evidence.

## Choose your next step

| I want to…                               | Start here                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| Send a model request and see its trace   | [Quickstart](./get-started/quickstart.md)                                 |
| Install Provon or connect to an instance | [Install Provon](./get-started/install.md)                                |
| Guard local agent tool calls             | [Agent hooks](./tracing/agent-hooks.md)                                   |
| Route model calls through Provon         | [Gateway quickstart](./ai-gateway/quickstart.md)                          |
| Configure routing, limits, or guardrails | [AI Gateway](./ai-gateway/index.md) · [Guardrails](./guardrails/index.md) |
| Understand an agent failure              | [Findings](./findings/index.md)                                           |
| Connect tools through an MCP endpoint    | [MCP Gateway](./mcp/index.md)                                             |
| Operate my own deployment                | [Self-hosting](./self-hosting/index.md)                                   |
| Automate a workflow                      | [CLI](./cli/index.md) · [API reference](./api/index.md)                   |

## From request to repair

```mermaid
flowchart LR
  capture["Capture evidence"] --> inspect["Inspect traces"]
  inspect --> review["Review Findings"]
  review --> handoff["Hand off repair work"]
  handoff --> verify["Verify new traces"]
  verify --> inspect
```

| Boundary        | What to expect                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------ |
| AI Gateway      | Routing and configured guardrails apply to model calls that pass through it.                     |
| Agent hooks     | PreToolUse decisions guard local tool execution before a tool runs.                              |
| Advanced ingest | OTLP and transcript capture add evidence; they do not intercept calls or tool execution.         |
| Findings        | Review supported problems with trace evidence. A healthy conversation may produce no Finding.    |
| Repair handoff  | Create linked work in your issue tracker. Provon does not edit your repository or apply patches. |
| Verification    | Compare new evidence. A closed issue or missing telemetry does not prove a repair worked.        |

## Documentation sections

| Section                                 | What you will find                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Get started](./get-started/index.md)   | Installation, onboarding, first request, core concepts, and integration choices.            |
| [Tracing](./tracing/index.md)           | Gateway and agent-hook capture, trace exploration, and diagnosis-ready evidence.            |
| [Findings](./findings/index.md)         | Diagnostic Rules, review decisions, recurring problems, and repair handoff.                 |
| [AI Gateway](./ai-gateway/index.md)     | Providers, routing, usage limits, request tracing, and Gateway-based model comparison.      |
| [Guardrails](./guardrails/index.md)     | Rule catalog, sensitive data, prompt safety, tool governance, semantic policy, and testing. |
| [MCP Gateway](./mcp/index.md)           | Register, publish, authorize, and call tools through Provon.                                |
| [Self-hosting](./self-hosting/index.md) | Node and Cloudflare deployment, configuration, security, and operations.                    |
| [CLI](./cli/index.md)                   | Authentication, workspaces, capture, diagnosis, and administration commands.                |
| [API reference](./api/index.md)         | Authentication, request fields, responses, and endpoint-specific limits.                    |

### Common tasks

- **Connect:** [Gateway setup](./ai-gateway/quickstart.md) ·
  [Agent hooks](./tracing/agent-hooks.md) ·
  [DeepSeek Harness plugin](./tracing/deepseek-harness.md) ·
  [Advanced ingest](./tracing/opentelemetry.md)
- **Inspect:** [Explore traces](./tracing/explore.md) ·
  [Tracing best practices](./tracing/best-practices.md) ·
  [Diagnostic Rules](./findings/rules.md)
- **Protect:** [Guardrails](./guardrails/index.md) ·
  [Usage limits](./ai-gateway/limits.md) · [MCP authorization](./mcp/security.md)
- **Improve:** [Repair handoff](./findings/repair-handoff.md) ·
  [Repair and verification workflow](./get-started/repair-loop.md)
- **Resolve setup issues:** [Troubleshooting](./get-started/troubleshooting.md) ·
  [Gateway troubleshooting](./ai-gateway/troubleshooting.md) ·
  [MCP troubleshooting](./mcp/troubleshooting.md)

For a machine-readable page index, see [`llms.txt`](./llms.txt).
