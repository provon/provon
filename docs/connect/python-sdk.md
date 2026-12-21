---
description: Install and use provon — evaluate tool calls, enforce fail modes, manage conversation state with GuardSession, and fetch memory context in Python.
updated: 2026-12-19
---

# Python SDK

`provon` is the official synchronous, [`httpx`](https://www.python-httpx.org/)-based
Python SDK (Python 3.9+). It is the supported programmatic integration path
for your own runtime and covers the full Guard request contract, fail-mode
enforcement, conversation session state, decision evidence, and memory context.

```mermaid
flowchart LR
  A["Tool call + transcript window"] --> S["GuardSession / evaluate_tool_call"]
  S --> E["Provon guard evaluation"]
  E --> R["EvaluateResult / EnforcementResult"]
  R --> D{"allow / deny / ask"}
```

## Install and initialize

```bash
pip install provon
```

Only runtime dependency is `httpx`. The key needs `guard:invoke` (default key
includes it); the project is derived from the key.

```python
import os
from provon import Provon

client = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    base_url="https://api.provon.dev",  # default; http://127.0.0.1:3000 locally
    timeout=8.0,                        # seconds; per-call timeout overrides it
    fail_mode="open",                   # "open" (default) | "closed"
    record_decision=True,               # default: record Trace decision span
    # project_id="proj_123",            # optional; selects project-qualified memory path
)
# Close the connection pool with a context manager:
with Provon(api_key=os.environ["PROVON_API_KEY"]) as client:
    ...
```

## Evaluate a tool call

`evaluate_tool_call` maps friendly snake_case input to the wire envelope and
returns an `EvaluateResult`.

```python
result = client.evaluate_tool_call(
    conversation_id="session_123",
    name="Bash",
    kind="shell",  # defaults to "native_tool"
    arguments={"command": "rm -rf build"},
    call_id="call_2", cwd="/repo",
    justification="The user asked to clean the build directory.",
    delta=[
        {"id": "msg_1", "role": "user", "content": "Clean up the build directory."},
        {"id": "msg_2", "role": "assistant", "content": "I will confirm the contents first."},
    ],
)

if result.decision == "deny":
    raise PermissionError(result.reason)
if result.decision == "ask":
    confirm_or_deny(result.reason)  # hosts without confirmation must deny
```

All pending tool-call kinds and conditional fields are typed:

| Kind                                                       | Required target fields                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| `shell` / `terminal_input` / `permissions` / `native_tool` | —                                                                           |
| `mcp`                                                      | `mcp={"server": ..., "tool": ..., "connector": ...}`                        |
| `network`                                                  | `network={"host": ..., "protocol": ..., "port": ..., "triggerCallId": ...}` |
| `file_write`                                               | optional `files=[...]`                                                      |

Set `arguments_truncated=True` when arguments were truncated before sending.

```python
client.evaluate_tool_call(
    conversation_id="session_123",
    name="mcp__github__search",
    kind="mcp",
    mcp={"server": "github", "tool": "search", "connector": "github"},
    arguments={"query": "repo:provon"},
)
```

`runtime`, `agent` and `workspace` dicts on the friendly method use the wire's
camelCase keys (`sandboxMode`, `delegationDepth`, `gitBranch`, ...).

## Enforce with fail mode

`enforce_tool_call` applies the same safety semantics as installed agent hooks:
`fail_mode` on transport errors, always deny on `401`/`403`/`413`, action-hash
verification, failed-review handling, `not_evaluated` handling, and an ask
policy. It never raises for transport or policy errors.

```python
enforced = client.enforce_tool_call(
    conversation_id="session_123",
    name="Bash",
    kind="shell",
    arguments={"command": "rm -rf build"},
    delta=[{"id": "msg_1", "role": "user", "content": "Clean up the build directory."}],
    on_ask="deny",  # default; "return" surfaces ask to your confirmation flow
)

if not enforced.allowed:
    raise PermissionError(enforced.reason or "Blocked by Provon")
```

`EnforcementResult` carries `decision`, `allowed`, `reason`, `failed`, `status`,
`result` and `error`. Key rules:

- Transport/API errors follow `fail_mode` (`open` allows with `failed=True`,
  `closed` denies). `401`/`403`/`413` always deny.
- The echoed `actionHash` is verified against the action you sent; mismatch
  denies.
- `not_evaluated` is treated through `fail_mode`; it is never a completed allow.
- `failed`/`timed_out`/`aborted` honor the server's project failure-policy
  decision while flagging `failed=True`.
- A rejected cursor is cleared and retried once without it.

## Sessions and conversation state

`GuardSession` owns the state agent hooks otherwise persist in a checkpoint
file: the opaque cursor, delivered entry ids, retained root-user instructions
and sticky compaction flag. Pass the recent transcript window with stable ids;
already-delivered entries are skipped automatically.

```python
from provon import GuardSession

session = GuardSession(
    client,
    conversation_id="session_123",
    source="claude",
    runtime={"sandboxMode": "workspace-write", "network": "restricted"},
    workspace={"cwd": "/repo", "gitBranch": "main"},
)

result = session.enforce_tool_call(
    name="Bash",
    kind="shell",
    arguments={"command": "rm -rf build"},
    delta=[
        {"id": "msg_1", "role": "user", "content": "Clean up the build directory."},
        {"id": "msg_2", "role": "assistant", "content": "I will inspect it first."},
    ],
)
```

`delta` accepts friendly `{"role", "content", "id"?}` messages or raw wire
entries (`user`, `assistant`, `tool_call`, `tool_output`). Entries without an
`id` receive a stable generated id that stays the same when the same failed
call is retried.

State persists through a pluggable `GuardSessionStore` (default
`InMemoryGuardSessionStore`). For process restarts or multi-process runtimes,
implement `load(conversation_id)` / `save(conversation_id, state)` on your
storage.

## Per-call options

All evaluate/enforce methods accept:

- `timeout`: per-call timeout in seconds (overrides the client timeout);
- `headers`: extra request headers merged over client headers;
- `trace_id` / `parent_span_id`: mapped to `x-otel-trace-id` /
  `x-otel-parent-span-id` so decision and review spans join your host trace.
  Without trace headers Provon derives one deterministic trace id per
  conversation.

## Memory context

`memory_context` fetches the bounded, pre-framed project memory block used by
agent hooks. By default it calls the key-derived `/v1/memories/context` route
(the project comes from the API key, like guard and traces). It is best-effort
(returns `None` on failure) with a 4000ms default timeout.

```python
baseline = client.memory_context(layer="baseline")
recall = client.memory_context(layer="recall", query=user_prompt)
if recall and recall.context:
    inject_additional_context(recall.context)
```

`recall` defaults to `limit=8`; `baseline` uses the server's session-start
budget unless you pass `limit`. Pass `project_id` (constructor or per call) only
to select the explicit `/v1/projects/:projectId/memories/context` twin. Memory
management/sync still uses the [Memory API](../api/memories.md).

## Async API

`AsyncProvon` mirrors `Provon` over `httpx.AsyncClient`, and
`AsyncGuardSession` mirrors `GuardSession` with the same state helpers and
store protocol:

```python
from provon import AsyncGuardSession, AsyncProvon

async with AsyncProvon(api_key=os.environ["PROVON_API_KEY"]) as client:
    session = AsyncGuardSession(client, "session_123", source="claude")
    enforced = await session.enforce_tool_call(
        name="Bash",
        kind="shell",
        arguments={"command": "rm -rf build"},
        delta=[{"id": "msg_1", "role": "user", "content": "Clean up the build directory."}],
    )
```

`evaluate_tool_call`, `enforce_tool_call`, `evaluate`, `enforce` and
`memory_context` are awaitable with the same arguments and per-call options.

## Result fields

`evaluate_tool_call` and `evaluate` return an `EvaluateResult` dataclass with
snake_case fields. In per-rule audit actions `decision` is `allow` while
`would_block`/`would_ask` report enforcement; `mode` is `off` or `enforce`.

| Field                              | Meaning                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| `decision`                         | `allow`, `deny`, or `ask`.                                                                     |
| `allowed`                          | True only when `status == "completed"` and `decision == "allow"`.                              |
| `denied` / `requires_confirmation` | Convenience decision checks.                                                                   |
| `reason`                           | Client-safe explanation.                                                                       |
| `decision_source`                  | `rule`, `model`, `fallback`, or `none`.                                                        |
| `review_id`                        | Stable review identity (`evaluationId`).                                                       |
| `cursor`                           | Opaque watermark to pass as `cursor=` next call.                                               |
| `status`                           | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                             |
| `duration_ms`                      | Server review time in ms.                                                                      |
| `mode`                             | `off` or `enforce`.                                                                            |
| `would_block` / `would_ask`        | Enforcement-equivalent results (relevant for per-rule audit actions).                          |
| `assessment`                       | `Assessment` (`outcome`, `risk_level`, `user_authorization`, `p_deny`, `rationale`) or `None`. |
| `rule`                             | Deciding `Rule` or `None`.                                                                     |
| `failure`                          | `Failure` (`kind`, `retryable`, `message`) or `None`.                                          |
| `not_evaluated_reason`             | Present when `status == "not_evaluated"`.                                                      |
| `raw`                              | Complete original response dictionary.                                                         |

> A `not_evaluated` response is **not** a policy allow. `enforce_tool_call`
> applies your fail mode to it.

## Errors and timeouts

```python
from provon import ProvonAPIError, ProvonNetworkError, ProvonTimeout

try:
    result = client.evaluate_tool_call(name="Bash", conversation_id="conv_1")
except ProvonAPIError as exc:      # status_code, code, field, message
    ...
except ProvonTimeout:             # after timeout seconds (default 8)
    ...
except ProvonNetworkError:        # connection failures
    ...
```

`ProvonAPIError.code` is e.g. `FORBIDDEN` / `INVALID_GUARD_REQUEST`; canonical
and flat error bodies are parsed. Set `timeout` above the server review deadline
and below your host timeout. A missing key or `401`/`403` must always deny; HTTP
`200` with `status="failed"` is not an allow — use `enforce_tool_call` for
built-in fail-mode handling.

## Low-level client

`client.evaluate(envelope)` and `client.enforce(envelope)` send an already
assembled wire dict unchanged. Both accept `timeout`, `headers`, `trace_id`
and `parent_span_id`. Prefer `evaluate_tool_call` / `GuardSession` unless you
are writing a host adapter.

## Next

<CardGrid columns="2">
  <Card title="TypeScript SDK" icon="terminal" href="./typescript-sdk.md" desc="The same workflow in TypeScript."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="The same workflow in Go."/>
</CardGrid>
