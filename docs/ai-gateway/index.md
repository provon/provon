---
description: "Provon's AI Gateway is an OpenAI-compatible gateway that authenticates callers, routes to providers, applies guardrails and limits, and records trace evidence."
updated: 2026-12-03
---

# AI Gateway

The AI Gateway sits between your application and the model providers you connect. Your
application sends an OpenAI-compatible request to the Gateway; the Gateway authenticates the
caller, selects a configured upstream provider, applies guardrails and usage limits, forwards
the request, and records the attempt as trace evidence. Applications keep one base URL and one
API key while upstream providers, retries, fallback, and policy decisions stay on the Gateway.

The Gateway governs the model-call path only. It does not manage MCP tool registries, run local
scripts, inspect the browser, or replace project permissions. Tool-side rules live in the
[MCP Gateway](../mcp/index.md); management routes and credentials live in the management API.

```mermaid
flowchart LR
  App[Application or agent] --> GW[AI Gateway]
  GW --> Up[Upstream model provider]
  GW --> Trace[Trace evidence]
  Trace --> Rules[Rules]
  Rules --> Findings[Findings]
  Findings --> Handoff[Repair handoff]
```

## What is an AI gateway?

An AI gateway is the boundary between an application and the model providers it uses. It exposes
one API contract, resolves each request to a provider and model, applies policy before and after
the upstream call, and records the attempt. Without that boundary, provider selection, credentials,
retries, and policy live in every client.

Provon's gateway keeps the OpenAI-compatible request shape and moves those decisions server-side.
The client keeps one base URL and one project API key; the gateway owns provider credentials,
routing, limits, guardrails, and trace capture.

Provon's gateway is open source (MIT) and self-hostable on Node or Cloudflare; the managed demo is
optional. See [Self-hosting](../self-hosting/index.md) and the
[source repository](https://github.com/provon/provon).

## What it does

- **Single caller contract.** Clients use the OpenAI-compatible shape against the Gateway base
  URL; the Gateway translates provider-specific requests where a provider requires it.
- **Provider-neutral routing.** Configure one or more provider keys; model policies and the
  Auto Router choose among them, retry on failure, and fall over to a backup target.
- **Policy on the request path.** Usage limits cap requests, tokens, and spend per caller scope;
  guardrails inspect prompts and completions and block or transform a call before it reaches the
  client.
- **Traceable attempts.** Every attempt records model, provider, latency, tokens, status, and any
  guardrail decision, linked to the caller context supplied by the client. Captured evidence
  feeds Rules and Findings in the existing review workflow.

## What it does not do

- It does not resell models or bundle paid quotas. Upstream credentials belong to the providers
  you configure; the Gateway holds them server-side and uses them only on model calls.
- It does not execute agent tools, local shell commands, or browser actions. Registered tool calls
  are governed by the [MCP Gateway](../mcp/index.md); local shell and browser actions belong to
  the agent host itself.
- It does not migrate historical product data, and request bodies are not retained indefinitely.
  Payload capture follows the observability policy you configure.

## Objects you configure

| Object         | Purpose                                                                           | Where you manage it                                                   |
| -------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Provider key   | One upstream connection: provider, base URL, secret, and enabled state            | Workbench **Providers**; `provon gateway providers`                   |
| Model binding  | Maps a Gateway model id to the upstream model served by a provider key            | Provider details; `provon gateway providers bind-model`               |
| Model Policies | Ordered primary target, same-model fallbacks, and substitutions per model pattern | **Routing** → Model Policies; `provon gateway routing model-policies` |
| Auto Router    | Load-balanced, cost- and health-aware selection among compatible targets          | **Routing** → Auto Router; `provon gateway routing auto-router`       |
| Usage limits   | Per-scope request rate or token / spend budgets                                   | Project settings; `provon gateway settings update`                    |
| Guardrails     | Deterministic and semantic rules over prompts, completions, and tool results      | **Guardrails**; `provon gateway guardrails`                           |
| Trace Capture  | Which requests keep full evidence, and which headers travel into spans            | **Providers** → Request traces; `provon gateway observability`        |

## Request lifecycle

1. The client sends a request to the Gateway with a project API key.
2. The Gateway resolves the caller and checks the capability and project-wide enabled state.
3. Routing resolves the requested model to a concrete upstream target, applying policy rules and
   the Auto Router.
4. Guardrails and usage limits evaluate the request; a violation produces a structured error or an
   audited decision before the upstream call.
5. The upstream call executes with retry, circuit state, and fallback attempts recorded separately.
6. The response streams back to the caller; the attempt's usage, status, latency, and decisions
   become trace evidence under the request's conversation or trace id.

## Scope boundaries

| Boundary             | Belongs to the Gateway                                                                            | Belongs elsewhere                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Model requests       | `/v1/chat/completions`, `/v1/responses`, embeddings, images, audio, decisions, Realtime WebSocket | MCP tool registration, tool policy, and publication under `/mcp`       |
| Caller identity      | Project API key with `gateway:invoke`; session users through Workbench permissions                | Account, organization membership, and sign-in configuration            |
| Upstream credentials | Provider key secrets held server-side; never returned to callers                                  | OAuth connector tokens and repository integrations                     |
| Decisions on traffic | Route selection, retries, limits, guardrails, fallback                                            | Storage retention, export pipelines, and alert rules                   |
| Playground use       | The Playground exercises the Gateway model path for experimentation                               | Direct upstream calls outside the Gateway bypass every Gateway control |

## Task map

| Want to                                                                             | Go to                                           |
| ----------------------------------------------------------------------------------- | ----------------------------------------------- |
| Connect a provider and send the first request                                       | [Gateway quickstart](./quickstart.md)           |
| Ask typed questions with calibrated probabilities                                   | [Decision models](./decisions.md)               |
| Switch an existing SDK from direct provider calls to the Gateway                    | [Gateway migration](./migration.md)             |
| Choose a provider type, add a custom OpenAI-compatible target, or test connectivity | [Model providers](./providers.md)               |
| Define policies, fallbacks, retries, and Auto Router behavior                       | [Routing](./routing.md)                         |
| Set request rate, token, or cost budgets                                            | [Usage limits](./limits.md)                     |
| Write guardrail rules for content, tools, and semantic policy                       | [Guardrails](../guardrails/index.md)            |
| See which requests keep traces and which attributes attach                          | [Gateway tracing](./tracing.md)                 |
| Use voice and Realtime model sessions over WebSocket                                | [Realtime Gateway](./realtime.md)               |
| Run the Gateway safely in a self-hosted deployment                                  | [Production Gateway](./production.md)           |
| Identify a failing call from its status code and body                               | [Gateway troubleshooting](./troubleshooting.md) |
| Adapt an OpenAI SDK, framework, or caller context header                            | [SDK integrations](./integrations.md)           |

## Next steps

1. Complete the [quickstart](./quickstart.md) and confirm a trace appears after the first call.
2. Review [Routing](./routing.md) before connecting a second provider.
3. Turn on [Trace Capture](./tracing.md) so policy decisions carry evidence.
