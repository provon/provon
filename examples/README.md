# Provon Examples

These examples are not agent framework tutorials. They show how an existing
agent connects to Provon and what evidence Provon records at each boundary.

## Before You Run

- Provon is running locally on `http://127.0.0.1:3000` (`pnpm dev:once`, the
  installer, or your own deployment).
- You have a project API key. The default key includes telemetry ingest and read,
  Gateway invoke, and guardrail evaluation. Examples that need additional
  capabilities explain how to obtain them.
- Gateway examples also need provider keys and models configured in the project.

Do not commit real API keys. Payload templates under each example contain no
credentials.

## Guard Model Calls

- [gateway-endpoints](./gateway-endpoints/) sends chat, responses, embedding,
  rerank, and image-generation requests through the Gateway so routing, usage,
  and policy evidence appears in Workspace.
- [guardrails-cost-policies](./guardrails-cost-policies/) applies a guardrail
  profile, sends a request containing PII and a fake secret, and shows the
  expected `409` block evidence and where to configure usage limits.

## Emit Trace Evidence

These examples add evidence only; they do not intercept calls or tool execution.

- [agent-observability-ts](./agent-observability-ts/) — TypeScript Hono agent.
- [agent-observability-python](./agent-observability-python/) — Python FastAPI
  agent.
- [agent-observability-go](./agent-observability-go/) — Go HTTP agent.

All three emit the same normalized attributes: one `invoke_agent` root span with
the user goal and final answer, one `execute_tool` child span with arguments and
result, and `gen_ai.conversation.id` on both spans. Use `PROVON_API_KEY` with
`telemetry:ingest`; traces are exported to `POST /v1/traces`.

## Diagnose A Run

- [diagnostics-findings](./diagnostics-findings/) emits a conversation with a
  contradictory tool result, queues an on-demand diagnostic run, and polls for
  the produced Finding. This is the end-to-end example for the evidence loop.

## Related Boundaries

Tool execution is guarded before a tool runs by agent hooks
([`provon setup guard`](../docs/tracing/agent-hooks.md)) or the DeepSeek Harness
plugin ([`@provon/dsh`](../docs/tracing/deepseek-harness.md)). OTLP examples add
evidence around those boundaries but cannot block a tool call.
