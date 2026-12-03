# Provon Examples

The examples in this directory are not agent framework tutorials. They show how
existing agents connect to Provon for a production evidence loop across Gateway,
OTLP traces, Workflow evaluation, and Guardrails.

Use these examples to verify integration boundaries:

- Gateway examples show how agent traffic can route through Provon for provider
  policy, cost policy, and request evidence.
- OTLP observability examples show how existing agents emit traces that appear
  in Provon Workspace Traces.
- Workflow and Guardrails examples show how trace evidence can feed review,
  findings, and automated checks.

## Observability Examples

- [agent-observability-ts](./agent-observability-ts/) - TypeScript Hono agent
  that exports an `agent.chat` root span and a `tool.kb_lookup` child span to
  Provon over OTLP/HTTP.
- [agent-observability-python](./agent-observability-python/) - Python agent
  that exports an `agent.chat` root span and a `tool.kb_lookup` child span to
  Provon over OTLP/HTTP.
- [agent-observability-go](./agent-observability-go/) - Go agent that exports
  an `agent.chat` root span and a `tool.kb_lookup` child span to Provon over
  OTLP/HTTP.

## Gateway Examples

- [gateway-endpoints](./gateway-endpoints/) - Minimal curl examples for routing
  chat, responses, embeddings, rerank, and image generation requests through the
  Provon Gateway.

## Diagnostics Examples

- [diagnostics-findings](./diagnostics-findings/) - Shell example that emits an
  OpenTelemetry trace with a `conversation.id`, triggers an on-demand diagnostic
  rule run, and polls for produced findings.

## Guardrails and Cost Examples

- [guardrails-cost-policies](./guardrails-cost-policies/) - Sends a deliberately
  risky Gateway request to exercise configured usage policies, guardrails, and
  cost policies.
