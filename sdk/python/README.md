# Provon Python SDK

The official Python client for the [Provon](https://provon.dev) public HTTP API.
Methods are grouped by HTTP route family on the client:

- `client.guard` — synchronous **allow**, **deny**, or **ask** decisions for a
  pending tool call (`POST /v1/guard`) and `GuardSession`.
- `client.memories` — project memory context and memory records
  (`/v1/memories...`).
- `client.traces` — OTLP trace ingest and trace reads (`/v1/traces...`).

It ships with the complete pending-tool-call contract, conversation session
state, host failure and ask policies, decision evidence headers, and strict
response validation. Guard, memory, and trace read methods accept
`project_id` per call to target the `/v1/projects/:projectId/...` route where
the API provides one.

- Requires Python 3.9+
- Runtime dependency: [`httpx`](https://www.python-httpx.org/)
- No network access is needed to run the test suite (`httpx.MockTransport`)

## Installation

```bash
pip install provon
```

For development with tests:

```bash
pip install -e ".[test]"
```

## Quick start

```python
import os

from provon import GuardRequest, Provon, ToolCall, user_message

client = Provon(api_key=os.environ["PROVON_API_KEY"])
# base_url defaults to "https://api.provon.dev"
# failure_handling defaults to "throw"

verdict = client.guard.decide(
    GuardRequest(
        conversation_id="conv_01J9Z8",
        tool_call=ToolCall(
            kind="shell",
            name="Bash",
            arguments={"command": "rm -rf build"},
        ),
        delta=[user_message("Clean up the build directory.", id="msg_1")],
    )
)
if not verdict.allowed:
    raise RuntimeError(f"Blocked by Provon: {verdict.reason or 'not authorized'}")
# verdict.decision == "allow" — run the tool.
```

Your project API key needs the capabilities for the routes you call:
`guard:invoke` for decisions, `memory:read` / `memory:write` for memories, and
`telemetry:ingest` / `telemetry:read` for traces. A default project key includes
the guard and read capabilities.

## Guard decisions

`client.guard.decide(request, ...)` is the single guard entry point. It
validates and normalizes the request once, calls `POST /v1/guard`, verifies the
echoed action hash, applies host policy, and returns a `GuardVerdict`:

| Field        | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `decision`   | Final host decision: `"allow"`, `"deny"`, or `"ask"`.                     |
| `allowed`    | `True` only when `decision == "allow"`.                                   |
| `failed`     | `True` when the evaluation or request did not complete cleanly.           |
| `reason`     | Client-safe explanation, or `None`.                                       |
| `evaluation` | `GuardEvaluation` projection, or `None` on request failure/hash mismatch. |
| `error`      | `GuardEnforcementError(code, message, status)` for handled failures.      |

### Host policy

`on_failure` controls request-level failures (transport errors, non-2xx
responses, malformed responses, session store failures). `on_ask` controls how
a server `ask` is surfaced:

```python
verdict = client.guard.decide(
    request,
    on_failure="closed",  # "throw" (default) | "open" | "closed"
    on_ask="return",      # "deny" (default) | "return"
)
```

- `on_failure="throw"` (default) raises `ProvonError`; pure API client behavior.
- `on_failure="open"` returns `allow` with `failed=True`, `evaluation=None`.
- `on_failure="closed"` returns `deny` with `failed=True`, `evaluation=None`.
- `401` / `403` / `413` always deny regardless of `on_failure`.
- Caller errors (`invalid_configuration`, `invalid_request`, `aborted`) always
  raise and are not subject to `on_failure`.
- Action hash: the SDK hashes the same normalized `tool_call` it sends. A
  missing or mismatched hash denies with `action_hash_mismatch` and
  `evaluation=None`.
- `not_evaluated` is always `failed=True`; `on_failure="closed"` turns it into
  `deny` while `open`/`throw` keeps the server decision. It is never a
  completed allow (`evaluation.allowed` stays `False`).
- `failed` / `timed_out` / `aborted` evaluations keep the server's decision and
  flag `failed=True`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST`, `field="cursor"`) is retried
  once without `cursor`.
- `on_ask="deny"` (default) downgrades a server `ask` to `deny`;
  `on_ask="return"` preserves `decision="ask"` (`allowed` stays `False`).

## Full tool-call contract

All pending tool-call kinds and conditional fields are supported:

```python
from provon import McpTarget, NetworkTarget, ToolCall

client.guard.decide(
    GuardRequest(
        conversation_id="conv_123",
        tool_call=ToolCall(
            kind="mcp",
            name="mcp__github__search",
            mcp=McpTarget(server="github", tool="search", connector="github"),
            arguments={"query": "repo:provon"},
        ),
    )
)

client.guard.decide(
    GuardRequest(
        conversation_id="conv_123",
        tool_call=ToolCall(
            kind="network",
            name="fetch_url",
            network=NetworkTarget(host="example.com", protocol="https", port=443),
            arguments={"url": "https://example.com"},
        ),
    )
)

client.guard.decide(
    GuardRequest(
        conversation_id="conv_123",
        tool_call=ToolCall(
            kind="file_write",
            name="Write",
            files=["/repo/src/index.py"],
            arguments_truncated=False,
            arguments={"path": "/repo/src/index.py"},
        ),
    )
)
```

Kinds: `shell`, `file_write`, `network`, `mcp`, `terminal_input`,
`permissions`, `native_tool`. `mcp` requires `mcp`, `network` requires
`network`, and `files` applies only to `file_write`; misplaced conditional
objects raise `invalid_request`. Arguments must be JSON: `datetime`, `set`,
`bytes`, non-finite numbers, non-string keys, and cyclic values raise
`invalid_request` before a request is sent.

`runtime`, `agent`, and `workspace` accept typed dataclasses (`RuntimeInfo`,
`AgentInfo`, `WorkspaceInfo`) or wire-key dicts (`sandboxMode`,
`delegationDepth`, `gitBranch`, ...). `project_instructions` accepts
`ProjectInstruction` values or wire dicts.

## Transcript entries

`delta` accepts `TranscriptEntry` values, wire dicts, or the helpers:

```python
from provon import assistant_message, user_message

user_message("Clean up the build directory.", id="msg_1")  # source defaults to "root_user"
user_message("Forwarded by the parent agent", source="parent_agent")
assistant_message("I will inspect it first.", id="msg_2")
```

Entries without an `id` receive a stable generated id (`sdk:<n>` in sessions)
that stays the same across retries of the same failed call. Only `user` entries
with `source="root_user"` authorize actions.

## Configuration

```python
client = Provon(
    api_key="pvk_...",                    # required
    base_url="https://api.provon.dev",    # optional; self-hosted / local origin
    timeout=8.0,                          # seconds; per-call timeout overrides it
    headers={"x-env": "prod"},            # optional static headers
    failure_handling="throw",             # "throw" (default) | "open" | "closed"
    record_decision=True,                 # default: ask the server to record a decision span
    session_store=store,                  # optional default GuardSessionStore
    transport=custom_transport,           # optional httpx transport (tests / proxies)
)
```

## Per-call options

`guard.decide`, `guard.decide_envelope`, and `session.decide` accept:

```python
verdict = client.guard.decide(
    request,
    timeout=5.0,                      # overrides the client timeout
    headers={"x-call": "1"},          # merged over client headers
    project_id="proj_123",            # /v1/projects/:projectId/guard
    trace_id="a" * 32,                # x-otel-trace-id
    parent_span_id="b" * 16,          # x-otel-parent-span-id
    record_decision=False,            # disable recording for this call
    on_failure="closed",
    on_ask="return",
)
```

`memories.*` and `traces.list/get/spans` accept `project_id`, `timeout`, and
`headers`; `traces.ingest` / `traces.ingest_bytes` accept `timeout` and
`headers`.

## Sessions and conversation state

`GuardSession` keeps the durable state agent hooks otherwise keep in their
checkpoint file:

- opaque server `cursor`;
- stable delivered entry ids, so callers can pass the recent transcript window
  idempotently;
- retained root-user instructions re-attested each turn;
- sticky compaction flag.

Create one with `client.guard.session(...)`:

```python
from provon import SessionRequest, ToolCall, assistant_message, user_message

session = client.guard.session(
    conversation_id="conv_01J9Z8",
    source="claude",
    runtime={"sandboxMode": "workspace-write", "network": "restricted"},
    workspace={"cwd": "/repo"},
)

verdict = session.decide(
    SessionRequest(
        tool_call=ToolCall(
            kind="shell",
            name="Bash",
            arguments={"command": "rm -rf build"},
        ),
        delta=[
            user_message("Clean up the build directory.", id="msg_1"),
            assistant_message("I will inspect it first.", id="msg_2"),
        ],
    )
)
```

`SessionRequest` omits `conversation_id`, `cursor`, and
`retained_user_instructions`; the session fills them from stored state. Session
options (`source`, `runtime`, `agent`, `workspace`, `project_instructions`) are
defaults that each `decide` call can override.

State persists through a pluggable `GuardSessionStore` using compare-and-set
writes; the default `MemoryGuardSessionStore` is in-process:

```python
import json
from dataclasses import asdict
from typing import Optional

from provon import GuardSessionRecord, GuardSessionState

class RedisStore:
    def load(self, conversation_id: str) -> Optional[GuardSessionRecord]:
        raw = redis.get(f"provon:session:{conversation_id}")
        if raw is None:
            return None
        data = json.loads(raw)
        return GuardSessionRecord(
            revision=data["revision"],
            state=GuardSessionState(**data["state"]),
        )

    def save(self, conversation_id, state, expected_revision) -> bool:
        # Return True only when the stored revision still equals expected_revision;
        # expected_revision is None on first create.
        return redis_cas(
            f"provon:session:{conversation_id}",
            asdict(state),
            expected_revision,
        )
```

A stale revision raises `session_conflict`; store errors or invalid state raise
`session_store_error`. Both are request failures, so `on_failure` applies (they
raise under the default `throw`). Decisions for the same conversation are
serialized within one client. Share a store through
`Provon(..., session_store=store)` or per session for restarts and multiple
processes.

## Memories

`client.memories` mirrors the memory routes:

```python
baseline = client.memories.context(layer="baseline")
recall = client.memories.context(layer="recall", query=user_prompt)
if recall.context:
    inject_additional_context(recall.context)

page = client.memories.list(kind="workflow", status="active")
if page.memories:
    client.memories.update(page.memories[0].id, status="invalid")
```

Methods: `context`, `list`, `search`, `sync`, `get`, `update`, `delete`.
`context` defaults to `layer="recall"`, `limit=8` for recall, truncates `query`
to 200 characters, and defaults the request timeout to 4 seconds. Pass
`project_id="proj_1"` for the project-qualified route. `sync` accepts
`MemorySyncEntry` values or wire dicts. `update` takes keyword-only `content`,
`title` (`None` clears the title), and `status`; omitted fields are not sent.
API and transport errors raise `ProvonError`; responses are strictly validated.

## Traces

`client.traces` covers OTLP trace ingest and trace reads:

```python
export = {
    "resourceSpans": [
        {
            "resource": {"attributes": []},
            "scopeSpans": [
                {
                    "scope": {"name": "my-agent"},
                    "spans": [
                        {
                            "traceId": "a" * 32,
                            "spanId": "b" * 16,
                            "name": "tool",
                            "kind": 1,
                            "startTimeUnixNano": "1700000000000000000",
                            "endTimeUnixNano": "1700000001000000000",
                            "status": {"code": 1},
                            "attributes": [],
                        }
                    ],
                }
            ],
        }
    ]
}
ingested = client.traces.ingest(export)  # OTLP JSON

ingested = client.traces.ingest_bytes(
    gzipped,
    content_type="application/x-protobuf",
    content_encoding="gzip",
)

page = client.traces.list(
    query="checkout",
    search_type=["span-name", "content"],
)
overview = client.traces.get(page.traces[0].trace_id)
spans = client.traces.spans(overview.summary.trace_id, limit=100)
```

`ingest` returns `TraceIngestResult(partial_success, queued, job_id)`.
`ingest_bytes` accepts OTLP JSON or protobuf bytes and an optional
`content_encoding` (`identity`, `gzip`, `deflate`). `list` supports `limit`
1–500, `cursor`, `query`, `search_type`, `level`, `issue`, `filter`, and
`range`; `get` and `spans` accept `limit` and `cursor`. A missing trace makes
`get` raise `ProvonError(code="TRACE_NOT_FOUND", status=404)`, and
`overview.summary` is always present. Read calls accept `project_id` for the
project-qualified route.

## Trace evidence and decision recording

Guard requests send `x-provon-record-decision: 1` by default so Provon records
one `provon.guard.tool_call` span for every decision (including `allow`) in
Traces. Pass `trace_id` / `parent_span_id` to join your host trace; otherwise
the server derives a deterministic trace id per conversation. `guard` does not
upload full session traces — use `client.traces.ingest` or your OTel SDK.

## Result fields

`verdict.evaluation` is the snake_case projection of the `POST /v1/guard`
response:

| Field                                                               | Meaning                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `decision`                                                          | Server decision: `"allow"`, `"deny"`, or `"ask"`.                     |
| `allowed`                                                           | `True` only when `status == "completed"` and `decision == "allow"`.   |
| `status`                                                            | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.    |
| `cursor`                                                            | Opaque watermark to echo next call for this conversation, or `None`.  |
| `decision_source`                                                   | `"rule"`, `"model"`, `"fallback"`, or `"none"`.                       |
| `would_block` / `would_ask`                                         | Enforcement-equivalent results (relevant for per-rule audit actions). |
| `assessment`                                                        | `outcome`, `risk_level`, `user_authorization`, `p_deny`, `rationale`. |
| `rule`                                                              | Deciding rule detail or `None`.                                       |
| `failure`                                                           | `kind`, `retryable`, `message`, or `None`.                            |
| `mode`                                                              | `off` or `enforce` (audit is a per-rule action, not a project mode).  |
| `evaluation_id`, `call_id`, `action_hash`, `matched`, `duration_ms` | Identity/timing facts.                                                |
| `not_evaluated_reason`                                              | Present when `status == "not_evaluated"`.                             |

`not_evaluated` is not a completed allow: `evaluation.allowed` is `False`, and
`guard.decide` sets `verdict.failed` and applies `on_failure`.

## Errors

Every raised failure is a `ProvonError` with a stable `code`:

```python
import os

from provon import GuardRequest, Provon, ProvonError, ToolCall

client = Provon(api_key=os.environ["PROVON_API_KEY"])

try:
    client.guard.decide(
        GuardRequest(
            conversation_id="conv_1",
            tool_call=ToolCall(kind="shell", name="Bash"),
        )
    )
except ProvonError as exc:
    print(exc.code)     # SDK-level code or a server code
    print(exc.status)   # HTTP status for API errors, else None
    print(exc.field)    # rejected request field, when reported
    print(str(exc))
```

- SDK-level codes: `invalid_configuration`, `invalid_request`, `aborted`,
  `timeout`, `network_error`, `invalid_response`, `session_conflict`,
  `session_store_error`.
- API errors carry the server code, for example `INVALID_GUARD_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, or
  `SETTINGS_UNAVAILABLE`.

With the default `failure_handling="throw"`, `guard.decide` raises on
transport/API failures; `open` and `closed` return a `GuardVerdict` instead.
Caller errors always raise. `memories` and `traces` always raise.

## Raw envelope

`client.guard.decide_envelope(envelope, ...)` sends an already assembled
camelCase guard envelope dict. It still validates the envelope, verifies the
action hash, and applies the same failure/ask policy. Prefer `guard.decide`
for typed requests.

## Async API

`AsyncProvon` mirrors `Provon` over `httpx.AsyncClient`; `client.guard.session`
returns an `AsyncGuardSession` whose async store calls are awaited when they
return awaitables.

```python
import asyncio
import os

from provon import AsyncProvon, GuardRequest, ToolCall, user_message

async def main() -> None:
    async with AsyncProvon(api_key=os.environ["PROVON_API_KEY"]) as client:
        verdict = await client.guard.decide(
            GuardRequest(
                conversation_id="conv_1",
                tool_call=ToolCall(
                    kind="shell",
                    name="Bash",
                    arguments={"command": "rm -rf build"},
                ),
                delta=[user_message("Clean up the build directory.")],
            ),
            on_failure="closed",
        )
        if not verdict.allowed:
            raise RuntimeError(verdict.reason or "Blocked by Provon")

asyncio.run(main())
```

`await client.memories.*` and `await client.traces.*` accept the same arguments
as the synchronous client. Use `await client.aclose()` or the async context
manager to release the connection pool.

## Development / tests

```bash
pip install httpx pytest
python -m pytest sdk/python/tests -q
```

Tests use `httpx.MockTransport` and make no real network requests.

## License

MIT
