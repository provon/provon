# Gateway Endpoints

Minimal curl examples for sending different OpenAI-compatible request shapes
through the Provon Gateway.

Use this when you already have an agent, application, or script that can call
OpenAI-compatible APIs. Provon sits on the Gateway path so those requests can
produce routing, provider policy, and cost evidence in Workspace.

This is not an agent framework example and does not run a Provon eval.

## Prerequisites

- Provon is running locally on `http://127.0.0.1:3000`.
- You have a project API key that is allowed to call the Gateway.
- The project has provider keys and endpoint-specific models configured in
  Provon. A chat model does not necessarily support embeddings, rerank, or
  image generation.

## Configure

From this directory:

```sh
export PROVON_GATEWAY_BASE_URL=http://127.0.0.1:3000/gateway/v1
export PROVON_API_KEY=replace-with-your-project-api-key
export PROVON_MODEL=replace-with-your-configured-model
```

`PROVON_GATEWAY_BASE_URL` is optional. The script defaults to:

```text
http://127.0.0.1:3000/gateway/v1
```

`PROVON_MODEL` is a fallback for all scripts. Prefer endpoint-specific model
variables when your project uses different providers or models per endpoint:

```sh
export PROVON_CHAT_MODEL=replace-with-your-chat-model
export PROVON_RESPONSES_MODEL=replace-with-your-responses-model
export PROVON_EMBEDDING_MODEL=replace-with-your-embedding-model
export PROVON_RERANK_MODEL=replace-with-your-rerank-model
export PROVON_IMAGE_MODEL=replace-with-your-image-model
```

Do not commit real API keys. Payload templates under `payloads/` intentionally
contain no credentials.

## Endpoint Examples

| Endpoint              | Script                             | Payload template                 | Model variable           |
| --------------------- | ---------------------------------- | -------------------------------- | ------------------------ |
| `/chat/completions`   | `scripts/send-chat-completion.sh`  | `payloads/chat-completion.json`  | `PROVON_CHAT_MODEL`      |
| `/responses`          | `scripts/send-response.sh`         | `payloads/response.json`         | `PROVON_RESPONSES_MODEL` |
| `/embeddings`         | `scripts/send-embedding.sh`        | `payloads/embedding.json`        | `PROVON_EMBEDDING_MODEL` |
| `/rerank`             | `scripts/send-rerank.sh`           | `payloads/rerank.json`           | `PROVON_RERANK_MODEL`    |
| `/images/generations` | `scripts/send-image-generation.sh` | `payloads/image-generation.json` | `PROVON_IMAGE_MODEL`     |

Run the chat completions example:

```sh
./scripts/send-chat-completion.sh
```

Run another endpoint by setting the matching model variable:

```sh
PROVON_EMBEDDING_MODEL=replace-with-your-embedding-model \
./scripts/send-embedding.sh
```

Each script sends:

```text
POST ${PROVON_GATEWAY_BASE_URL}/<endpoint>
Authorization: Bearer ${PROVON_API_KEY}
content-type: application/json
```

with an OpenAI-compatible JSON body for that endpoint.

You can also issue the request directly:

```sh
curl -sS "${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}/chat/completions" \
  -H "authorization: Bearer ${PROVON_API_KEY}" \
  -H 'content-type: application/json' \
  -d "{
    \"model\": \"${PROVON_MODEL}\",
    \"messages\": [
      {
        \"role\": \"system\",
        \"content\": \"You are a concise assistant.\"
      },
      {
        \"role\": \"user\",
        \"content\": \"Explain what evidence Provon records for this gateway request.\"
      }
    ]
  }"
```

## Inspect Evidence

After the request succeeds, open Provon Workspace and inspect Traces or Gateway
views for the request. Depending on your configured provider and model routing,
you should be able to review request evidence such as:

- request latency
- token usage and cost signals when returned by the provider
- provider and model attempt details
- routing and policy decisions applied by the Gateway

The exact fields depend on the configured provider, model, and Gateway policy.

## Verify

```sh
sh -n scripts/send-chat-completion.sh
sh -n scripts/send-response.sh
sh -n scripts/send-embedding.sh
sh -n scripts/send-rerank.sh
sh -n scripts/send-image-generation.sh
test -f README.md
test -f scripts/send-chat-completion.sh
test -f payloads/chat-completion.json
test -f payloads/response.json
test -f payloads/embedding.json
test -f payloads/rerank.json
test -f payloads/image-generation.json
```
