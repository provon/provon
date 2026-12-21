# Provon Python SDK

The official Python SDK for [Provon](https://provon.dev). Ask Provon whether a
pending tool call should run **allow**, **deny**, or **ask** before it executes,
and enforce that decision with the same safety semantics as the installed agent
hooks.

The SDK is the supported programmatic integration path. It includes the full
pending-tool-call request contract, stateful conversation sessions, fail-mode
enforcement, local action-hash verification, decision-span recording, and
project memory context retrieval.

- Requires Python 3.9+
- Runtime dependency: [`httpx`](https://www.python-httpx.org/) (synchronous client)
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

from provon import GuardSession, Provon

client = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    base_url="https://api.provon.dev",  # the default
    fail_mode="closed",  # deny on transport/API failures; default is "open"
)

session = GuardSession(
    client,
    "conv_01J9Z8",
    source="claude",
    workspace={"cwd": "/repo", "gitBranch": "main"},
)

decision = session.enforce_tool_call(
    "Bash",
    kind="shell",  # defaults to "native_tool"
    arguments={"command": "npm test"},
    delta=[{"id": "msg_1", "role": "user", "content": "Run the test suite"}],
)

if not decision.allowed:
    raise PermissionError(decision.reason or "Blocked by Provon")
# decision.decision == "allow" — run the tool.
```

`enforce_tool_call` returns an `EnforcementResult` and never raises for
transport, timeout, or API failures; the client's `fail_mode` decides whether
those failures allow or deny. Use `on_ask="return"` to surface `ask` to your
confirmation UI instead of downgrading it to `deny`.

## Configuration

```python
client = Provon(
    api_key="pvk_...",                   # required, needs guard:invoke
    base_url="https://api.provon.dev",   # optional
    timeout=8.0,                         # seconds; default 8.0
    headers={"x-env": "prod"},           # static headers for every request
    fail_mode="open",                    # "open" (default) | "closed"
    record_decision=True,                # default: send x-provon-record-decision: 1
    # project_id="proj_123",             # optional; selects project-qualified memory path
)
```

Every `evaluate*` / `enforce*` call accepts per-call transport options:

```python
result = client.evaluate_tool_call(
    name="bash",
    conversation_id="conv_1",
    timeout=5.0,                           # overrides the client timeout
    headers={"x-call": "1"},              # merged over client headers
    trace_id="a" * 32,                    # x-otel-trace-id
    parent_span_id="b" * 16,              # x-otel-parent-span-id
)
```

Guard requests send `x-provon-record-decision: 1` by default so the server
records one `provon.guard.tool_call` span for every decision (including
`allow`). Pass `record_decision=False` to disable it. Provide `trace_id` and
`parent_span_id` to join your host trace; otherwise the server derives a
deterministic trace id per conversation.

`fail_mode` must be `"open"` or `"closed"`; any other value raises
`ProvonError` at construction time.

## Full tool-call contract

All pending tool-call kinds and conditional fields are supported:

```python
client.evaluate_tool_call(
    name="mcp__github__search",
    conversation_id="conv_123",
    kind="mcp",
    mcp={"server": "github", "tool": "search", "connector": "github"},
    arguments={"query": "repo:provon"},
)

client.evaluate_tool_call(
    name="fetch_url",
    conversation_id="conv_123",
    kind="network",
    network={"host": "example.com", "protocol": "https", "port": 443},
    arguments={"url": "https://example.com"},
)

client.evaluate_tool_call(
    name="Write",
    conversation_id="conv_123",
    kind="file_write",
    files=["/repo/src/index.py"],
    arguments_truncated=False,
    arguments={"path": "/repo/src/index.py", "content": "..."},
)
```

Kinds: `shell`, `file_write`, `network`, `mcp`, `terminal_input`,
`permissions`, `native_tool` (default). `mcp` and `network` require their
conditional target objects and `files` applies to `file_write`.

Additional envelope evidence uses the wire's camelCase field names:

```python
client.evaluate_tool_call(
    name="bash",
    conversation_id="conv_123",
    cursor="cur_previous",                 # omit on the first call
    call_id="call_2",
    cwd="/repo",
    justification="The user asked to clean the build directory.",
    source="claude",                       # claude | codex | cursor | opencode | dsh | pi
    delta=[
        {"id": "msg_1", "role": "user", "content": "Clean up the build directory."},
        {"id": "msg_2", "role": "assistant", "content": "I will inspect it first."},
    ],
    retained_user_instructions=["Do not touch migrations."],
    is_compacted=False,
    runtime={"sandboxMode": "workspace-write", "approvalPolicy": "on-request", "network": "restricted"},
    agent={"origin": "main", "delegationDepth": 0},
    workspace={"cwd": "/repo", "gitBranch": "feat/clean-build", "gitHead": "abc1234"},
    project_instructions=[{"path": "/repo/AGENTS.md", "text": "..."}],
)
```

`arguments` accepts any JSON value (object, array, string, number, boolean).
`runtime`, `agent`, `workspace`, and `projectInstructions` are sent as the
camelCase wire objects shown above (for example `sandboxMode`,
`delegationDepth`, `gitBranch`, `gitHead`).

The friendly delta is mapped automatically:

- `{"role": "user", "content": ...}` → `{"kind": "user", "source": "root_user", "text": ...}`
- `{"role": "assistant", "content": ...}` → `{"kind": "assistant", "text": ...}`
- An optional string `id` is forwarded as the stable entry id.
- Raw wire entries with `kind` in `user`, `assistant`, `tool_call`, or
  `tool_output` are copied through unchanged, including tool history and
  non-root user sources.

For complete control over the envelope, send it with `evaluate(envelope)` or
`enforce(envelope)`; both accept the same per-call transport options. Prefer
`GuardSession` so cursors, delivered ids, and retained instructions are
managed for you.

## Enforcement

`enforce_tool_call` and `enforce` apply the agent-hook enforcement semantics:

- `401` / `403` always deny. `413` always denies with the API message or
  `"Tool call is too large for guardrail evaluation."`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST` on field `cursor`) is retried
  once with the cursor removed. `GuardSession` also clears its stored cursor.
- Other transport, timeout, and API errors follow `fail_mode`: `"open"` allows
  (`failed=True`, `reason=None`), `"closed"` denies with the error message.
- The returned `action_hash` is verified against the locally computed canonical
  action hash; a missing or mismatched hash denies with
  `"Provon guard returned a decision for a different action."`.
- `status="not_evaluated"` sets `failed=True`; `fail_mode="closed"` denies,
  while `"open"` keeps the server decision.
- `status` in `failed` / `timed_out` / `aborted` sets `failed=True` and keeps
  the server's failure-policy decision.
- `ask` is downgraded to `deny` unless you pass `on_ask="return"`.

```python
enforced = client.enforce_tool_call(
    name="Bash",
    conversation_id="conv_1",
    kind="shell",
    arguments={"command": "rm -rf build"},
    delta=[{"id": "msg_1", "role": "user", "content": "Clean up the build directory."}],
    on_ask="deny",  # default; use "return" to surface ask to your confirmation UI
)

if not enforced.allowed:
    raise PermissionError(enforced.reason or "Blocked by Provon")
```

`EnforcementResult` fields:

| Field      | Description                                                           |
| ---------- | --------------------------------------------------------------------- |
| `decision` | Final decision after fail mode, status handling, and ask policy.      |
| `reason`   | Client-safe explanation or `None`.                                    |
| `failed`   | True for transport/config failures, failed reviews, or hash mismatch. |
| `status`   | Server status (`completed`, `not_evaluated`, `failed`, …) or `None`.  |
| `result`   | Underlying `EvaluateResult` when an HTTP response was received.       |
| `error`    | Underlying exception for transport/API failures, otherwise `None`.    |

`allowed` is true only when the final `decision` is `allow`; `denied` mirrors
`decision == "deny"`.

## Sessions and conversation state

`GuardSession` owns the durable state that agent hooks keep in their session
checkpoint:

- opaque server `cursor`;
- delivered delta entry ids (pass the recent transcript window idempotently);
- retained root-user instructions re-attested each turn (last 8, 2,000 chars each);
- stable generated entry ids for entries without an `id`
  (`sdk:<sequence>`), reused across retries of a failed call;
- sticky compaction (`isCompacted` stays true after a successful compacted call).

State persists through a pluggable `GuardSessionStore`; the default is
`InMemoryGuardSessionStore`, which deep-copies state on load and save. Provide
a disk, Redis, or database store to share state across processes:

```python
from typing import Optional

from provon import GuardSessionState, GuardSessionStore

class RedisStore(GuardSessionStore):
    def load(self, conversation_id: str) -> Optional[GuardSessionState]:
        raw = redis.get(f"provon:session:{conversation_id}")
        return GuardSessionState(**json.loads(raw)) if raw else None

    def save(self, conversation_id: str, state: GuardSessionState) -> None:
        redis.set(f"provon:session:{conversation_id}", json.dumps(state.__dict__))
```

Use the session's `evaluate_tool_call(...)` / `enforce_tool_call(...)`
methods; they accept the same tool-call and per-call transport options as the
client plus `delta` and `is_compacted`. Configure `source`, `runtime`, `agent`,
`workspace`, and `project_instructions` on the session (or per call).

## Memory context

`memory_context` fetches the bounded, pre-framed project memory block used by
agent hooks for session-start baseline injection and per-prompt recall. It uses
the key-derived `/v1/memories/context` route by default (project from the API
key, like guard and traces), is best-effort, and returns `None` on failure:

```python
from provon import MemoryContext

context = client.memory_context(
    layer="recall",             # "recall" (default) | "baseline"
    query="deploy steps",       # trimmed, capped at 200 chars
    limit=8,                    # defaults to 8 for recall; baseline sends only if provided
    # project_id="proj_123",    # optional; selects /v1/projects/:id/memories/context
    timeout=4.0,                # seconds, default 4.0
    headers={"x-call": "1"},    # merged over client headers
)

if context and context.context:
    inject_into_prompt(context.context)
```

`MemoryContext` exposes `context` (`Optional[str]`), `memories`
(`List[Dict[str, Any]]`), and `raw` (the full response payload). Memory
management and sync remain REST API operations; the SDK helper covers retrieval
only.

## Async API

`AsyncProvon` mirrors `Provon` for asyncio applications (`httpx.AsyncClient`).
`AsyncGuardSession` mirrors `GuardSession` and reuses the same state helpers and
store protocol.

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
    if not enforced.allowed:
        raise RuntimeError(enforced.reason or "Blocked by Provon")
```

`await client.evaluate_tool_call(...)`, `await client.enforce_tool_call(...)`,
`await client.memory_context(...)` and the raw `evaluate` / `enforce` methods
accept the same arguments and per-call options as the synchronous client.

## Result fields

`evaluate_tool_call` and `evaluate` return an `EvaluateResult` dataclass with
snake_case fields mirroring the API response:

| Field                  | Description                                                                |
| ---------------------- | -------------------------------------------------------------------------- |
| `decision`             | `allow`, `deny`, or `ask`.                                                 |
| `reason`               | Client-safe explanation.                                                   |
| `review_id`            | Stable review identity (`evaluationId`).                                   |
| `status`               | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.         |
| `cursor`               | Opaque watermark to echo as `cursor`; `None` when the server sends null.   |
| `mode`                 | `off` or `enforce` (audit is a per-rule action, not a project mode).       |
| `call_id`              | Echo of the reviewed action id.                                            |
| `action_hash`          | Server-computed hash of the action.                                        |
| `matched`              | Whether a rule or assessment threshold matched.                            |
| `would_block`          | Enforcement-equivalent block result (relevant for per-rule audit actions). |
| `would_ask`            | Enforcement-equivalent ask result.                                         |
| `decision_source`      | `rule`, `model`, `fallback`, or `none`.                                    |
| `assessment`           | `Assessment` dataclass or `None`.                                          |
| `rule`                 | Deciding `Rule` dataclass or `None`.                                       |
| `failure`              | `Failure` dataclass or `None`.                                             |
| `duration_ms`          | Server-side review time.                                                   |
| `not_evaluated_reason` | Present when `status` is `not_evaluated`.                                  |
| `raw`                  | The complete original response dictionary.                                 |

Convenience properties: `result.allowed` requires
`status == "completed" and decision == "allow"`; `result.denied` mirrors
`decision == "deny"`; `result.requires_confirmation` mirrors
`decision == "ask"`.

`not_evaluated` is not a completed allow. Use `enforce_tool_call` /
`enforce` to apply your fail mode automatically.

## Action hash

The guard response `actionHash` is verified locally with the same canonical
JSON contract as the server (`provon.action_hash`):

```python
from provon import action_hash

assert action_hash("shell", "Bash", {"command": "npm test"}).startswith("sha256:")
```

Object keys are sorted, separators are compact, non-ASCII text stays UTF-8,
and numbers follow JavaScript `JSON.stringify` formatting (integral floats
serialize without `.0`).

## Error handling

`evaluate_tool_call` and `evaluate` raise `ProvonError` subclasses; enforcement
methods map those failures through `fail_mode`.

```python
from provon import (
    Provon,
    ProvonAPIError,
    ProvonError,
    ProvonNetworkError,
    ProvonTimeout,
)

try:
    result = client.evaluate_tool_call(name="bash", conversation_id="conv_1", arguments={...})
except ProvonAPIError as exc:
    # HTTP non-2xx: exc.status_code, exc.code, exc.field, str(exc)
    print(exc.status_code, exc.code, exc.field, exc)
except ProvonTimeout:
    ...
except ProvonNetworkError:
    ...
except ProvonError:
    ...
```

`ProvonAPIError` exposes `status_code`, `code`, `field`, and the message. Both
the canonical `{"error": {"code", "message", "details": {"field"}}}` body and
the flat `{"code", "message"}` body are parsed.

## Resource cleanup

Use the client as a context manager to close the underlying `httpx` client:

```python
with Provon(api_key=...) as client:
    result = client.enforce_tool_call(name="bash", conversation_id="conv_1")
```

## Development / tests

```bash
pip install httpx pytest
python -m pytest sdk/python/tests -q
```

Tests use `httpx.MockTransport` and make no real network requests.

## License

MIT
