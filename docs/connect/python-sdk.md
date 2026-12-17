---
description: 'Install and use the official provon Python SDK to evaluate tool calls before execution, handle allow/deny/ask decisions, timeouts, and errors.'
updated: 2026-12-11
---

# Python SDK

`provon` is the official Python client for the Provon guard decision API. It is a synchronous
`httpx`-based client (Python 3.9+) with a friendly `evaluate_tool_call` helper and a raw
`evaluate` method for the full wire envelope.

## Install

```bash
pip install provon
```

The only runtime dependency is [`httpx`](https://www.python-httpx.org/).

## Initialize

```python
import os

from provon import Provon

client = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    base_url="https://api.provon.dev",  # the default
    timeout=8.0,                        # seconds
)
```

For a self-hosted or local deployment set `base_url` to your API origin, for example
`http://127.0.0.1:3000`. The project key needs the `evaluations:invoke` capability, which the
default key includes. Use the client as a context manager to close its connection pool:

```python
with Provon(api_key=os.environ["PROVON_API_KEY"]) as client:
    ...
```

## Evaluate a tool call

```python
result = client.evaluate_tool_call(
    conversation_id="session_123",
    name="Bash",
    kind="shell",  # defaults to "native_tool"
    arguments={"command": "rm -rf build"},
    call_id="call_2",
    cwd="/repo",
    justification="The user asked to clean the build directory.",
    delta=[
        {"role": "user", "content": "Clean up the build directory."},
        {"role": "assistant", "content": "I will confirm the contents first."},
    ],
)

# Echo result.cursor as cursor= on the next call for this conversation.
cursor = result.cursor

if result.decision == "deny":
    raise PermissionError(result.reason)

if result.decision == "ask":
    # Route through your host's confirmation flow; hosts without one must deny.
    confirm_or_deny(result.reason)
```

Pass the full evidence set when available:

```python
result = client.evaluate_tool_call(
    conversation_id="session_123",
    name="send_email",
    kind="network",
    arguments={"to": "team@example.com", "subject": "Deploy notes"},
    source="codex",  # claude | codex | cursor | opencode | dsh | pi
    cwd="/repo",
    delta=[{"role": "user", "content": "Send the deploy notes to the team."}],
    runtime={"sandbox_mode": "workspace-write", "network": "restricted"},
    agent={"origin": "main", "delegation_depth": 0},
    workspace={"cwd": "/repo", "git_branch": "feat/release"},
    project_instructions=[{"path": "AGENTS.md", "text": "Do not email secrets."}],
)
```

## Delta format

The friendly `delta` accepts `{"role": "user" | "assistant", "content": "...", "id"?}` entries for
only the new items since the last `cursor` and is mapped automatically:

- `user` → `{"kind": "user", "source": "root_user", "text": ...}` — direct human input is treated
  as authoritative root-user evidence.
- `assistant` → `{"kind": "assistant", "text": ...}`.

Keep `conversation_id` stable and pass the previous response's `cursor`. The server merges the delta
with the durable trace window (trace ingestion is required). The `kind` values are `shell`,
`file_write`, `network`, `mcp`, `terminal_input`, `permissions`, and `native_tool` (the default).
Use `native_tool` only when no more specific kind fits. For `tool_call`/`tool_output` history,
non-root sources such as `parent_agent` or `automation`, or compaction flags, use the raw
`evaluate` method.

## Result fields

`evaluate_tool_call` and `evaluate` return an `EvaluateResult` dataclass with snake_case fields that
mirror the HTTP response:

| Field                       | Meaning                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| `decision`                  | `allow`, `deny`, or `ask`.                                                                     |
| `reason`                    | Client-safe explanation.                                                                       |
| `decision_source`           | `rule`, `model`, `fallback`, or `none`.                                                        |
| `review_id`                 | Stable review identity.                                                                        |
| `cursor`                    | Opaque watermark to pass as `cursor=` on the next call for this conversation.                  |
| `status`                    | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                             |
| `duration_ms`               | Server-side review time in milliseconds.                                                       |
| `mode`                      | `off`, `audit`, or `enforce`.                                                                  |
| `would_block` / `would_ask` | Enforcement-equivalent results, relevant in `audit` mode.                                      |
| `assessment`                | `Assessment` (`outcome`, `risk_level`, `user_authorization`, `p_deny`, `rationale`) or `None`. |
| `rule`                      | The deciding `Rule` or `None`.                                                                 |
| `failure`                   | `Failure` (`kind`, `retryable`, `message`) or `None`.                                          |
| `not_evaluated_reason`      | Present when `status` is `not_evaluated`.                                                      |
| `raw`                       | The complete original response dictionary.                                                     |

Convenience properties `result.allowed`, `result.denied`, and
`result.requires_confirmation` mirror the decision. In `audit` mode the decision is `allow` while
`would_block`/`would_ask` report the enforcement-equivalent outcome. A `not_evaluated` response is
not a policy allow.

## Raw envelope

If you already build the wire envelope, send it unchanged:

```python
result = client.evaluate(
    {
        "stage": "tool_call_pre",
        "source": "dsh",
        "conversationId": "session_123",
        "cursor": previous_cursor,
        "delta": [
            {"kind": "user", "source": "root_user", "text": "List the directory."},
        ],
        "toolCall": {
            "kind": "shell",
            "name": "Bash",
            "arguments": {"command": "ls"},
        },
    }
)
```

The envelope is posted to `POST /v1/eval` exactly as provided. The project is derived from the
API key. See the
[Guardrail Evaluation API](../api/guardrail-evaluation.md) for the complete contract and limits.

## Error handling and timeouts

```python
from provon import ProvonAPIError, ProvonNetworkError, ProvonTimeout

try:
    result = client.evaluate_tool_call(name="Bash", arguments={"command": "..."})
except ProvonAPIError as exc:
    # Non-2xx response: exc.status_code, exc.code, exc.field, str(exc)
    ...
except ProvonTimeout:
    ...
except ProvonNetworkError:
    ...
```

- `ProvonAPIError` exposes `status_code`, `code` (for example `FORBIDDEN`, `INVALID_REQUEST`),
  `field`, and `message`; both canonical and flat error bodies are parsed.
- `ProvonTimeout` is raised after the configured `timeout` seconds (default 8). Set it slightly
  above the server review deadline and below your host's hook timeout.
- `ProvonNetworkError` covers connection failures. A missing key or `401`/`403` must always deny
  the action regardless of your fail mode.
- A known policy with a failed evaluation can return HTTP `200` with `status="failed"` and a
  project-configured decision — inspect `status`/`failure` instead of assuming `allow`.
- On timeout or network failure, apply an explicit fail mode for your risk posture; high-risk
  actions should fail closed (deny) or move to confirmation. Installed hooks document the matching
  `open`/`closed` behavior in [Agent Hooks](./agent-hooks.md#fail-mode).

## Relation to the HTTP API

The SDK is a synchronous wrapper around `POST /v1/eval` with
`Authorization: Bearer <api_key>`; the project is derived from the key. Every call can be reproduced with curl as shown in the
[HTTP API overview](./guard-api.md). The SDK is a guard-decision client and does not proxy model
traffic; model-backed checks run server-side from the model configured in Workbench
**Settings → Models**.
