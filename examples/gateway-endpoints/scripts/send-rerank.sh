#!/bin/sh

set -eu

gateway_base_url=${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}
model=${PROVON_RERANK_MODEL:-${PROVON_MODEL:-}}

if [ -z "${PROVON_API_KEY:-}" ]; then
  echo "PROVON_API_KEY is required." >&2
  exit 1
fi

if [ -z "$model" ]; then
  echo "PROVON_RERANK_MODEL or PROVON_MODEL is required." >&2
  exit 1
fi

curl -sS "${gateway_base_url%/}/rerank" \
  -H "authorization: Bearer ${PROVON_API_KEY}" \
  -H "content-type: application/json" \
  -d @- <<EOF
{
  "model": "${model}",
  "query": "Which document explains what Provon records for a Gateway request?",
  "documents": [
    "Gateway traces capture request latency, provider attempts, token usage, and policy decisions.",
    "Workspace settings let teams configure provider keys, routing, and guardrails.",
    "Unrelated deployment notes describe how to run a local server."
  ],
  "top_n": 2
}
EOF
