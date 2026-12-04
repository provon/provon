#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf 'Usage: %s <endpoint>\n\nEndpoints: chat-completion, response, embedding, rerank, image-generation\n' "$0" >&2
  exit 2
fi

script_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
example_dir=$(CDPATH= cd "$script_dir/.." && pwd)
gateway_base_url=${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}

case "$1" in
  chat-completion)
    endpoint=/chat/completions
    payload=$example_dir/payloads/chat-completion.json
    model=${PROVON_CHAT_MODEL:-${PROVON_MODEL:-}}
    model_var=PROVON_CHAT_MODEL
    ;;
  response)
    endpoint=/responses
    payload=$example_dir/payloads/response.json
    model=${PROVON_RESPONSES_MODEL:-${PROVON_MODEL:-}}
    model_var=PROVON_RESPONSES_MODEL
    ;;
  embedding)
    endpoint=/embeddings
    payload=$example_dir/payloads/embedding.json
    model=${PROVON_EMBEDDING_MODEL:-${PROVON_MODEL:-}}
    model_var=PROVON_EMBEDDING_MODEL
    ;;
  rerank)
    endpoint=/rerank
    payload=$example_dir/payloads/rerank.json
    model=${PROVON_RERANK_MODEL:-${PROVON_MODEL:-}}
    model_var=PROVON_RERANK_MODEL
    ;;
  image-generation)
    endpoint=/images/generations
    payload=$example_dir/payloads/image-generation.json
    model=${PROVON_IMAGE_MODEL:-${PROVON_MODEL:-}}
    model_var=PROVON_IMAGE_MODEL
    ;;
  *)
    printf 'Unknown endpoint: %s\n\nEndpoints: chat-completion, response, embedding, rerank, image-generation\n' "$1" >&2
    exit 2
    ;;
esac

if [ -z "${PROVON_API_KEY:-}" ]; then
  printf 'PROVON_API_KEY is required.\n' >&2
  exit 1
fi

if [ -z "$model" ]; then
  printf '%s or PROVON_MODEL is required.\n' "$model_var" >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  printf 'jq is required to read the payload template.\n' >&2
  exit 1
fi

jq --arg model "$model" '.model = $model' "$payload" |
  curl -sS "${gateway_base_url%/}${endpoint}" \
    -H "authorization: Bearer ${PROVON_API_KEY}" \
    -H 'content-type: application/json' \
    -d @-
