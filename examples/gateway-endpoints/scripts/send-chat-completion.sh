#!/bin/sh

set -eu

gateway_base_url=${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}
model=${PROVON_CHAT_MODEL:-${PROVON_MODEL:-}}

if [ -z "${PROVON_API_KEY:-}" ]; then
  echo "PROVON_API_KEY is required." >&2
  exit 1
fi

if [ -z "$model" ]; then
  echo "PROVON_CHAT_MODEL or PROVON_MODEL is required." >&2
  exit 1
fi

curl -sS "${gateway_base_url%/}/chat/completions" \
  -H "authorization: Bearer ${PROVON_API_KEY}" \
  -H "content-type: application/json" \
  -d @- <<EOF
{
  "model": "${model}",
  "messages": [
    {
      "role": "system",
      "content": "You are a concise assistant."
    },
    {
      "role": "user",
      "content": "Explain what evidence Provon records for this gateway request."
    }
  ]
}
EOF
