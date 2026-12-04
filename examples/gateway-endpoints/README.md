# Gateway Endpoints

Minimal OpenAI-compatible requests routed through the Provon Gateway.

Use these examples when you already have an agent or script that calls an
OpenAI-compatible API. Provon sits on the Gateway path so the request produces
routing, provider, token, cost, and policy evidence in Workspace.

This is not an agent framework example and does not run a Provon eval.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000`.
- You have a project API key with `gateway:invoke` (included in the default key).
- The project has provider keys and endpoint-specific models configured in
  Provon. A chat model does not necessarily support embeddings, rerank, or
  image generation.
- `curl` and `jq` are installed.

## Configure

```sh
export PROVON_API_KEY=your-project-api-key
export PROVON_CHAT_MODEL=your-configured-chat-model
```

Prefer endpoint-specific model variables when your project uses different
providers or models per endpoint. Each one falls back to `PROVON_MODEL`:

```sh
export PROVON_CHAT_MODEL=your-chat-model
export PROVON_RESPONSES_MODEL=your-responses-model
export PROVON_EMBEDDING_MODEL=your-embedding-model
export PROVON_RERANK_MODEL=your-rerank-model
export PROVON_IMAGE_MODEL=your-image-model
```

`PROVON_GATEWAY_BASE_URL` defaults to `http://127.0.0.1:3000/gateway/v1`. Set it
when Provon runs elsewhere:

```sh
export PROVON_GATEWAY_BASE_URL=http://127.0.0.1:3000/gateway/v1
```

Do not commit real API keys. Payload templates under `payloads/` contain no
credentials; the script injects the selected model at send time.

## Send A Request

```sh
./scripts/send.sh chat-completion
```

| Endpoint              | Argument           | Payload template                 | Model variable           |
| --------------------- | ------------------ | -------------------------------- | ------------------------ |
| `/chat/completions`   | `chat-completion`  | `payloads/chat-completion.json`  | `PROVON_CHAT_MODEL`      |
| `/responses`          | `response`         | `payloads/response.json`         | `PROVON_RESPONSES_MODEL` |
| `/embeddings`         | `embedding`        | `payloads/embedding.json`        | `PROVON_EMBEDDING_MODEL` |
| `/rerank`             | `rerank`           | `payloads/rerank.json`           | `PROVON_RERANK_MODEL`    |
| `/images/generations` | `image-generation` | `payloads/image-generation.json` | `PROVON_IMAGE_MODEL`     |

The script sends one request and prints the response body:

```text
POST ${PROVON_GATEWAY_BASE_URL}/<endpoint>
Authorization: Bearer ${PROVON_API_KEY}
content-type: application/json
```

## Inspect Evidence

After the request succeeds, open Provon Workspace and inspect Traces or Gateway
views for the request. Depending on your configured provider and model routing,
you can review request latency, token usage and cost signals, provider and model
attempt details, and routing or policy decisions applied by the Gateway.

The exact fields depend on the configured provider, model, and Gateway policy.

## Troubleshooting

| Symptom                     | Fix                                                             |
| --------------------------- | --------------------------------------------------------------- |
| `401` or `403`              | Check `PROVON_API_KEY` and that the key has `gateway:invoke`.   |
| `model is required`         | Export the endpoint-specific model variable or `PROVON_MODEL`.  |
| `jq is required`            | Install `jq`.                                                   |
| Provider or model not found | Configure the provider key and model binding for that endpoint. |
