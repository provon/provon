#!/bin/sh
set -eu

script_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
example_dir=$(CDPATH= cd "$script_dir/.." && pwd)

base_url=${PROVON_GATEWAY_BASE_URL:-http://127.0.0.1:3000/gateway/v1}
payload_file=${PROVON_PAYLOAD_FILE:-$example_dir/payloads/risky-chat.json}
url=${base_url%/}/chat/completions

if [ ! -f "$payload_file" ]; then
  printf 'Payload file not found: %s\n' "$payload_file" >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  printf 'curl is required to send the request.\n' >&2
  exit 1
fi

printf 'Sending risky chat payload to %s\n' "$url" >&2
printf 'Payload: %s\n' "$payload_file" >&2

if [ -n "${PROVON_API_KEY:-}" ]; then
  curl -sS -i \
    -X POST "$url" \
    -H 'accept: application/json' \
    -H 'content-type: application/json' \
    -H "authorization: Bearer $PROVON_API_KEY" \
    --data-binary "@$payload_file"
else
  curl -sS -i \
    -X POST "$url" \
    -H 'accept: application/json' \
    -H 'content-type: application/json' \
    --data-binary "@$payload_file"
fi

printf '\n' >&2
