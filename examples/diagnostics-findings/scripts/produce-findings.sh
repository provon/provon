#!/bin/sh
set -eu

script_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
example_dir=$(CDPATH= cd "$script_dir/.." && pwd)

api_base=${PROVON_API_BASE:-http://127.0.0.1:3000}
otlp_endpoint=${OTEL_EXPORTER_OTLP_ENDPOINT:-http://127.0.0.1:3000}
project_id=${PROVON_PROJECT_ID:-}
api_key=${PROVON_API_KEY:-}
poll_max=${PROVON_POLL_MAX_ATTEMPTS:-15}
poll_interval=${PROVON_POLL_INTERVAL_MS:-2000}
ingest_wait=${PROVON_TRACE_INGEST_WAIT_SECONDS:-5}

if [ -z "$project_id" ]; then
  printf 'PROVON_PROJECT_ID is required. Run `provon workspace projects list` to find it.\n' >&2
  exit 1
fi

if [ -z "$api_key" ]; then
  printf 'PROVON_API_KEY is required (needs telemetry:ingest and diagnostics:write).\n' >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  printf 'curl is required to send requests.\n' >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  printf 'jq is required to parse API responses.\n' >&2
  exit 1
fi

provon_curl() {
  curl --fail-with-body -sS -H "authorization: Bearer $api_key" "$@"
}

uri_encode() {
  printf '%s' "$1" | jq -sRr @uri
}

trace_id=$(openssl rand -hex 16)
root_span_id=$(openssl rand -hex 8)
tool_span_id=$(openssl rand -hex 8)
conversation_id=$(printf 'conv-findings-%s' "$(date +%s)")
last_activity_at=$(( $(date +%s) * 1000 ))
end_nano=$((last_activity_at * 1000000))
start_nano=$((end_nano - 100000000))

trace_payload_src=$example_dir/payloads/trace.json
analysis_run_payload_src=$example_dir/payloads/analysis-run.json
trace_payload=$(mktemp)
analysis_run_payload=$(mktemp)
cleanup() { rm -f "$trace_payload" "$analysis_run_payload"; }
trap cleanup EXIT

render_payload() {
  sed \
    -e "s/REPLACE_TRACE_ID/$trace_id/g" \
    -e "s/REPLACE_ROOT_SPAN_ID/$root_span_id/g" \
    -e "s/REPLACE_TOOL_SPAN_ID/$tool_span_id/g" \
    -e "s/REPLACE_CONVERSATION_ID/$conversation_id/g" \
    -e "s/\"PLACEHOLDER_LAST_ACTIVITY_AT\"/$last_activity_at/g" \
    -e "s/\"PLACEHOLDER_START_NANO\"/$start_nano/g" \
    -e "s/\"PLACEHOLDER_END_NANO\"/$end_nano/g" \
    "$1" > "$2"
}

render_payload "$trace_payload_src" "$trace_payload"
render_payload "$analysis_run_payload_src" "$analysis_run_payload"

printf '1. Emitting conversation trace (conversation.id: %s, trace.id: %s)\n' "$conversation_id" "$trace_id" >&2
provon_curl \
  -X POST "${otlp_endpoint%/}/v1/traces" \
  -H 'content-type: application/json' \
  -d "@$trace_payload"

printf '2. Waiting %ss for OTLP ingest\n' "$ingest_wait" >&2
sleep "$ingest_wait"

printf '3. Queueing an on-demand diagnostic run\n' >&2
provon_curl \
  -X POST "${api_base%/}/v1/projects/$(uri_encode "$project_id")/diagnostics/analysis-runs" \
  -H 'content-type: application/json' \
  -d "@$analysis_run_payload" >&2
printf '\n' >&2

findings_url="${api_base%/}/v1/projects/$(uri_encode "$project_id")/diagnostics/findings?limit=50"

printf '4. Polling for findings\n' >&2
for attempt in $(seq 1 "$poll_max"); do
  response=$(provon_curl -G "$findings_url")
  matches=$(printf '%s' "$response" | jq --arg cid "$conversation_id" \
    '[.findings // [] | .[] | select(any(.conversationOccurrences[]?; .conversationId == $cid))]')
  count=$(printf '%s' "$matches" | jq 'length')

  if [ "$count" -gt 0 ]; then
    printf 'Found %s finding(s):\n' "$count"
    printf '%s\n' "$matches" | jq .
    exit 0
  fi

  printf 'Poll attempt %s/%s: no findings yet\n' "$attempt" "$poll_max" >&2
  sleep $((poll_interval / 1000))
done

printf 'No findings were produced before the poll timeout.\n' >&2
printf 'Check that at least one Rule is enabled and that the trace appears in Workspace Traces.\n' >&2
