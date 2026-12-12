---
description: 'Route model calls through the OpenAI-compatible /gateway/v1 endpoint or SystemOne decision models; guardrails apply on the model-call path.'
updated: 2026-12-12
---

# Model endpoint

The model endpoint is the **model-traffic** integration: point an OpenAI-compatible client at
Provon and guardrails, routing, usage limits, and trace capture apply to the chat completion. This
is distinct from the synchronous [Guard API](./guard-api.md), which evaluates a pending tool call
before execution.

## Endpoints at a glance

| Endpoint                                     | Boundary        | Returns                                                            | Capability                       |
| -------------------------------------------- | --------------- | ------------------------------------------------------------------ | -------------------------------- |
| `POST /gateway/v1/chat/completions`          | Model calls     | An OpenAI-compatible chat completion; guardrails apply on the path | `gateway:invoke`                 |
| `POST /v1/systemone` (alias `/v1/decisions`) | Decision models | Typed answers with calibrated probabilities                        | `gateway:invoke` (model traffic) |

## Base URLs

| Route group          | Managed base URL                       | Local Node base URL                |
| -------------------- | -------------------------------------- | ---------------------------------- |
| Model endpoint       | `https://<your-provon-gateway-origin>` | `http://127.0.0.1:3000/gateway/v1` |
| Control and read API | `https://<your-provon-api-origin>/v1`  | `http://127.0.0.1:3000/v1`         |

On a single-origin self-hosted deployment the model endpoint is also available under
`/v1/chat/completions`, while `/gateway/v1/chat/completions` keeps model traffic distinct from
management and OTLP routes.

## OpenAI-compatible chat completions

Point any OpenAI-compatible client at the gateway base URL and send a chat completion:

```bash
curl -i "$PROVON_GATEWAY_URL/chat/completions" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-4o-mini",
    "messages": [{ "role": "user", "content": "What makes an agent safe?" }]
  }'
```

Use `PROVON_GATEWAY_URL="https://<your-provon-gateway-origin>"` for managed and
`http://127.0.0.1:3000/gateway/v1` for local development. A successful call returns the
provider-compatible response and an `x-provon-request-id` header; the attempt appears in
**Traces**.

The gateway forwards the provider's response body unchanged, so the response `model` is the
upstream model id even when the request used a routing alias. The trace records the requested model
separately as `gateway.request.model`; use `x-provon-request-id` to correlate the two.

The endpoint applies the same guardrails, usage limits, routing, retries, and trace capture as the
gateway. Connect a provider key first in **Models**.

## Supported request families

The gateway proxies the OpenAI-compatible endpoint families below. Each family needs a model bound
to a provider that supports that capability; a chat model does not necessarily support embeddings,
rerank, or image generation.

| Family           | Path under the gateway base | Request shape                          |
| ---------------- | --------------------------- | -------------------------------------- |
| Chat completions | `/chat/completions`         | `messages`                             |
| Responses        | `/responses`                | `input`                                |
| Embeddings       | `/embeddings`               | `input` (string or array)              |
| Rerank           | `/rerank`                   | `query`, `documents`, optional `top_n` |
| Image generation | `/images/generations`       | `prompt`, optional `size` and `n`      |

Set the model per family when the project routes them to different providers:

```bash
export PROVON_CHAT_MODEL=your-chat-model
export PROVON_RESPONSES_MODEL=your-responses-model
export PROVON_EMBEDDING_MODEL=your-embedding-model
export PROVON_RERANK_MODEL=your-rerank-model
export PROVON_IMAGE_MODEL=your-image-model
```

Minimal bodies, one per family:

`POST /responses`

```json
{ "model": "your-responses-model", "input": "Explain what evidence Provon records." }
```

`POST /embeddings`

```json
{
  "model": "your-embedding-model",
  "input": ["Provon Gateway request evidence", "OpenTelemetry trace search"]
}
```

`POST /rerank`

```json
{
  "model": "your-rerank-model",
  "query": "Which document explains what Provon records for a request?",
  "documents": [
    "Gateway traces capture latency, provider attempts, token usage, and policy decisions.",
    "Workspace settings configure provider keys, routing, and guardrails.",
    "Unrelated deployment notes describe how to run a local server."
  ],
  "top_n": 2
}
```

`POST /images/generations`

```json
{
  "model": "your-image-model",
  "prompt": "A clean diagram of a model request flowing through a gateway into trace evidence.",
  "size": "1024x1024",
  "n": 1
}
```

Send any of them with the same bearer key and base URL; the response and the resulting Traces and
Gateway views carry the provider attempt, token or cost signals, and policy decisions.

## SystemOne decision models

`POST /v1/systemone` accepts `{ "state": ..., "questions": { ... }, "images?" }` and returns
`{ "answers": { ... }, "usage?": { ... } }` with calibrated probabilities. Use it for typed
classification, routing, scoring, and yes/no gates rather than generated text.

Provon connects to hosted decision providers and any custom SystemOne-compatible endpoint.

## Limits and failures

- `429` from the model endpoint follows the usage-limit contract.
- Guardrails on the model path can block or redact; the behavior is configured on the
  [Guardrails](../guardrails/index.md) page.
- For tool-execution decisions that must stop a call before it runs, use the
  [Guard API](./guard-api.md) or [Agent Hooks](./agent-hooks.md) instead.
