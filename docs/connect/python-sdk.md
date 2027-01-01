---
description: Install and use provon — the official Python client for Provon guard decisions, organization/project memories, and trace ingest/reads, with GuardSession, host failure/ask policies, async API, and decision evidence.
updated: 2026-12-24
---

# Python SDK

`provon` is the official Python client for the Provon public HTTP API
(Python 3.9+, [`httpx`](https://www.python-httpx.org/)). Methods are grouped by
HTTP route family: `client.guard`, `client.memories`, and `client.traces`; pass
`project_id` per call to target the `/v1/projects/:projectId/...` twin where the
API provides one.

```mermaid
flowchart LR
  A["Tool call + transcript"] --> G["client.guard.decide / GuardSession"]
  G --> E["POST /v1/guard"]
  E --> V["GuardVerdict"]
  V --> D{"allow / deny / ask"}
  M["client.memories.*"] --> MC["/v1/memories/*"]
  T["client.traces.*"] --> TC["/v1/traces/*"]
```

## Install and initialize

```bash
pip install provon
```

One client per API key, reused across calls. The key needs the capabilities
for the routes you call: `guard:invoke` for decisions, `memory:read` /
`memory:write` for memories, and `telemetry:ingest` / `telemetry:read` for
traces. A project-scoped key derives its project; an organization key needs
`project_id` per call for project-attributed routes (guard without one
evaluates organization rules only).

```python
import os

from provon import Provon

client = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    # base_url="https://api.provon.dev",  # default; http://127.0.0.1:3000 locally
    # timeout=8.0,                        # seconds; default; per-call timeout overrides it
    # headers={"x-env": "prod"},          # static headers
    # failure_handling="throw",           # "throw" (default) | "open" | "closed"
    # record_decision=True,               # default: record a Trace decision span
    # session_store=store,                # optional default GuardSessionStore
)
# Close the connection pool with a context manager:
with Provon(api_key=os.environ["PROVON_API_KEY"]) as client:
    ...
```

## Guard decisions

`client.guard.decide(request, ...)` maps a typed `GuardRequest` to the wire
envelope and returns a `GuardVerdict`. It is the single guard entry point:
validation, action-hash verification, failure handling and the ask policy all
happen here.

```python
import os

from provon import (
    GuardRequest,
    Provon,
    ToolCall,
    assistant_message,
    user_message,
)

client = Provon(api_key=os.environ["PROVON_API_KEY"])

verdict = client.guard.decide(
    GuardRequest(
        conversation_id="session_123",
        tool_call=ToolCall(
            name="Bash",
            kind="shell",
            arguments={"command": "rm -rf build"},
            call_id="call_2",
            cwd="/repo",
            justification="The user asked to clean the build directory.",
        ),
        delta=[
            user_message("Clean up the build directory.", id="msg_1"),
            assistant_message("I will confirm the contents first.", id="msg_2"),
        ],
    )
)

if not verdict.allowed:
    raise RuntimeError(verdict.reason or "Blocked by Provon")
```

`verdict` always carries `decision`, `allowed`, `failed`, `reason`,
`evaluation` and `error`. `evaluation` is `None` on a handled request failure
or an action-hash mismatch.

All pending tool-call kinds and conditional fields are typed:

| Kind                                                       | Required target fields                                    |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| `shell` / `terminal_input` / `permissions` / `native_tool` | —                                                         |
| `mcp`                                                      | `mcp=McpTarget(server=..., tool=..., connector=...)`      |
| `network`                                                  | `network=NetworkTarget(host=..., protocol=..., port=...)` |
| `file_write`                                               | optional `files=[...]`                                    |

`runtime`, `agent`, and `workspace` accept typed dataclasses (`RuntimeInfo`,
`AgentInfo`, `WorkspaceInfo`) or dicts with the wire's camelCase keys
(`sandboxMode`, `delegationDepth`, `gitBranch`, ...). Set
`arguments_truncated=True` when you truncated arguments before sending.
Conditional objects placed on another kind raise `invalid_request`, and
arguments must be JSON: `datetime`, `set`, `bytes`, non-finite numbers,
non-string keys and cycles raise `invalid_request` before a request is sent.

```python
from provon import GuardRequest, McpTarget, ToolCall

client.guard.decide(
    GuardRequest(
        conversation_id="session_123",
        tool_call=ToolCall(
            name="mcp__github__search",
            kind="mcp",
            mcp=McpTarget(server="github", tool="search", connector="github"),
            arguments={"query": "repo:provon"},
        ),
    )
)
```

## Host policy: failure handling and ask

`on_failure` controls request-level failures (transport errors, non-2xx
responses, malformed responses, session store failures); `on_ask` controls how
a server `ask` is surfaced.

```python
verdict = client.guard.decide(
    request,
    on_failure="closed",  # override client failure_handling
    on_ask="return",      # "deny" default; "return" keeps decision="ask"
)
```

| Setting                     | Values                     | Behavior                                             |
| --------------------------- | -------------------------- | ---------------------------------------------------- |
| `failure_handling` (client) | `"throw"` (default)        | Raise `ProvonError` on transport/API failure         |
|                             | `"open"`                   | Return `allow` with `failed=True`, `evaluation=None` |
|                             | `"closed"`                 | Return `deny` with `failed=True`, `evaluation=None`  |
| `on_failure` (per call)     | same as `failure_handling` | Overrides the client default for one call            |
| `on_ask` (per call)         | `"deny"` (default)         | Downgrade server `ask` to `deny`                     |
|                             | `"return"`                 | Keep `decision="ask"` (still `allowed=False`)        |

Key rules:

- `401` / `403` / `413` always deny regardless of `on_failure`.
- Caller errors (`invalid_configuration`, `invalid_request`, `aborted`) always
  raise and are not subject to `on_failure`.
- The SDK hashes the same normalized `tool_call` it sends; a missing or
  mismatched echoed `actionHash` denies with `action_hash_mismatch` and
  `evaluation=None`.
- `not_evaluated` is always `failed=True`; `on_failure="closed"` turns it into
  `deny`, and otherwise the server decision is kept. It is never a completed
  allow.
- `failed` / `timed_out` / `aborted` evaluations keep the server decision and
  flag `failed=True`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST`, `field="cursor"`) is retried
  once without `cursor`.

## Sessions and conversation state

`GuardSession` keeps the durable state agent hooks otherwise keep in their
checkpoint file: the opaque cursor, delivered entry ids, retained root-user
instructions and sticky compaction flag.

```python
from provon import SessionRequest, ToolCall, assistant_message, user_message

session = client.guard.session(
    conversation_id="session_123",
    source="claude",
    runtime={"sandboxMode": "workspace-write", "network": "restricted"},
    workspace={"cwd": "/repo", "gitBranch": "main"},
)

verdict = session.decide(
    SessionRequest(
        tool_call=ToolCall(
            name="Bash",
            kind="shell",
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
writes; the default `MemoryGuardSessionStore` is in-process. `save` receives
the state and `expected_revision` (`None` on first create) and must return
`True` only when the stored revision still matches:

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
        return redis_cas(
            f"provon:session:{conversation_id}",
            asdict(state),
            expected_revision,
        )
```

A stale revision raises `session_conflict`; store errors or invalid state raise
`session_store_error`. Both are request failures, so `on_failure` applies (they
raise under the default `"throw"`). Decisions for the same conversation are
serialized within one client. Share a store through
`Provon(..., session_store=store)` or per session for restarts and multiple
processes.

## Memories

`client.memories` mirrors the memory routes:

```python
context = client.memories.context(limit=40)
if context.context:
    inject_additional_context(context.context)

page = client.memories.list(status="active")
if page.memories:
    client.memories.update(page.memories[0].id, status="archived")
created = client.memories.create(
    content="Run pnpm release after CI is green."
)
```

| Method    | Route                           |
| --------- | ------------------------------- |
| `context` | `GET /v1/memories/context`      |
| `list`    | `GET /v1/memories`              |
| `create`  | `POST /v1/memories`             |
| `get`     | `GET /v1/memories/:memoryId`    |
| `update`  | `PATCH /v1/memories/:memoryId`  |
| `delete`  | `DELETE /v1/memories/:memoryId` |

`context` accepts an optional `limit` and defaults the request timeout to 4 seconds. `create`
accepts keyword-only `content` and optional `topics`; `update` accepts
keyword-only `content`, `topics` and `status`. Pass
`project_id="proj_1"` for the project-qualified route. Responses are strictly
validated; API and transport errors raise `ProvonError`.

## Traces

`client.traces` covers OTLP trace ingest and trace reads:

```python
ingested = client.traces.ingest(otlp_export)  # OTLP JSON dict

client.traces.ingest_bytes(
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
`get` raise `ProvonError(code="TRACE_NOT_FOUND", status=404)`; `overview.summary`
is always present. Read calls accept `project_id` for the project-qualified
route.

## Per-call options

`guard.decide`, `guard.decide_envelope` and `session.decide` accept:

- `timeout`: per-call timeout in seconds (overrides the client timeout);
- `headers`: extra request headers merged over client headers;
- `project_id`: selects `/v1/projects/:projectId/...`;
- `trace_id` / `parent_span_id`: mapped to `x-otel-trace-id` /
  `x-otel-parent-span-id` so decision and review spans join your host trace;
- `record_decision`: `False` disables decision-span recording for one call;
- `on_failure` / `on_ask`: per-call policy overrides.

`memories.*` and `traces.list/get/spans` accept `project_id`, `timeout`, and
`headers`; `traces.ingest` / `traces.ingest_bytes` accept `timeout` and
`headers`.

## Result fields

`verdict.evaluation` is the snake_case projection of the `POST /v1/guard`
response:

| Field                                                               | Meaning                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `decision`                                                          | Server decision: `"allow"`, `"deny"`, or `"ask"`.                     |
| `allowed`                                                           | `True` only when `status == "completed"` and `decision == "allow"`.   |
| `status`                                                            | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.    |
| `cursor`                                                            | Opaque watermark to echo next call, or `None`.                        |
| `decision_source`                                                   | `"rule"`, `"model"`, `"fallback"`, or `"none"`.                       |
| `would_block` / `would_ask`                                         | Enforcement-equivalent results (relevant for per-rule audit actions). |
| `assessment`                                                        | `outcome`, `risk_level`, `user_authorization`, `p_deny`, `rationale`. |
| `rule`                                                              | Deciding `RuleDetail` or `None`.                                      |
| `failure`                                                           | `kind`, `retryable`, `message`, or `None`.                            |
| `mode`                                                              | `off` or `enforce` (audit is a per-rule action, not a project mode).  |
| `evaluation_id`, `call_id`, `action_hash`, `matched`, `duration_ms` | Identity/timing facts.                                                |
| `not_evaluated_reason`                                              | Present when `status == "not_evaluated"`.                             |

## Errors and timeouts

```python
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
    print(exc.code, exc.status, exc.field, str(exc))
```

- SDK-level codes: `invalid_configuration`, `invalid_request`, `aborted`,
  `timeout`, `network_error`, `invalid_response`, `session_conflict`,
  `session_store_error`.
- API errors carry the server code, for example `INVALID_GUARD_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, or
  `SETTINGS_UNAVAILABLE`. `status` holds the HTTP status and `field` the
  rejected request field when reported; canonical and flat error bodies are
  parsed.
- With the default `failure_handling="throw"`, `guard.decide` raises on
  transport/API failures; `open` and `closed` return a `GuardVerdict` instead.
  Caller errors always raise. `memories` and `traces` always raise.

## Raw envelope

`client.guard.decide_envelope(envelope, ...)` sends an already assembled
camelCase guard envelope dict. It still validates the envelope, verifies the
action hash, and applies the same `on_failure` / `on_ask` policy. Prefer
`guard.decide` for typed requests.

## Async API

`AsyncProvon` mirrors `Provon` over `httpx.AsyncClient`; `client.guard.session`
returns an `AsyncGuardSession`, and async store methods that return awaitables
are awaited:

```python
import asyncio
import os

from provon import AsyncProvon, GuardRequest, ToolCall, user_message

async def main() -> None:
    async with AsyncProvon(api_key=os.environ["PROVON_API_KEY"]) as client:
        verdict = await client.guard.decide(
            GuardRequest(
                conversation_id="session_123",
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

## Next

<CardGrid columns="2">
  <Card title="TypeScript SDK" icon="terminal" href="./typescript-sdk.md" desc="The same workflow in TypeScript."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="The same workflow in Go."/>
</CardGrid>
