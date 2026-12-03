#!/bin/sh

set -eu

gateway_base_url=${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}
model=${PROVON_IMAGE_MODEL:-${PROVON_MODEL:-}}

if [ -z "${PROVON_API_KEY:-}" ]; then
  echo "PROVON_API_KEY is required." >&2
  exit 1
fi

if [ -z "$model" ]; then
  echo "PROVON_IMAGE_MODEL or PROVON_MODEL is required." >&2
  exit 1
fi

curl -sS "${gateway_base_url%/}/images/generations" \
  -H "authorization: Bearer ${PROVON_API_KEY}" \
  -H "content-type: application/json" \
  -d @- <<EOF
{
  "model": "${model}",
  "prompt": "A clean product diagram showing a model request flowing through an AI Gateway into trace evidence.",
  "size": "1024x1024",
  "n": 1
}
EOF
