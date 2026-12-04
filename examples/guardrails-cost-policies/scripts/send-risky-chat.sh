#!/bin/sh
set -eu

script_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
example_dir=$(CDPATH= cd "$script_dir/.." && pwd)

base_url=${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}
payload_file=${PROVON_PAYLOAD_FILE:-$example_dir/payloads/risky-chat.json}
model=${PROVON_CHAT_MODEL:-${PROVON_MODEL:-}}
url=${base_url%/}/chat/completions

if [ ! -f "$payload_file" ]; then
  printf 'Payload file not found: %s\n' "$payload_file" >&2
  exit 1
fi

if [ -z "${PROVON_API_KEY:-}" ]; then
  printf 'PROVON_API_KEY is required (project key with gateway:invoke).\n' >&2
  exit 1
fi

if [ -z "$model" ]; then
  printf 'PROVON_CHAT_MODEL or PROVON_MODEL is required.\n' >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  printf 'jq is required to read the payload template.\n' >&2
  exit 1
fi

printf 'Sending risky chat payload to %s\n' "$url" >&2
printf 'Expected in Enforce mode: HTTP 409 PROVON_GATEWAY_GUARD_TRIGGERED.\n' >&2

jq --arg model "$model" '.model = $model' "$payload_file" |
  curl -sS -i \
    -X POST "$url" \
    -H 'accept: application/json' \
    -H 'content-type: application/json' \
    -H "authorization: Bearer $PROVON_API_KEY" \
    --data-binary @-
