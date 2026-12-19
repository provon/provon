---
description: Install and use the provon Python SDK to evaluate tool calls before execution, enforce allow/deny/ask decisions, and handle timeouts and API errors.
updated: 2026-12-19
---

# Python SDK

`provon` is the official synchronous, [`httpx`](https://www.python-httpx.org/)-based client for the Guard API (Python 3.9+). It offers `evaluate_tool_call` and raw `evaluate`.

```mermaid
flowchart LR
  A["conversation + tool call"] --> T["evaluate_tool_call()"]
  R["Wire dict"] --> E["evaluate()"]
  T --> P["POST /v1/guard"]
  E --> P --> O["EvaluateResult"]
```

## Install and initialize

```bash
pip install provon
```

Only runtime dependency is `httpx`. The key needs `guard:invoke` (default key includes it); the project is derived from the key.

```python
import os
from provon import Provon

client = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    base_url="https://api.provon.dev",  # default; http://127.0.0.1:3000 locally
    timeout=8.0,                        # seconds
)
# Close the connection pool with a context manager:
with Provon(api_key=os.environ["PROVON_API_KEY"]) as client:
    ...
```

## Evaluate a tool call

Pass `result.cursor` as `cursor=` on the next call for this conversation.

```python
result = client.evaluate_tool_call(
    conversation_id="session_123",
    name="Bash",
    kind="shell",  # defaults to "native_tool"
    arguments={"command": "rm -rf build"},
    call_id="call_2", cwd="/repo",
    justification="The user asked to clean the build directory.",
    delta=[
        {"role": "user", "content": "Clean up the build directory."},
        {"role": "assistant", "content": "I will confirm the contents first."},
    ],
)
cursor = result.cursor

if result.decision == "deny":
    raise PermissionError(result.reason)
if result.decision == "ask":
    confirm_or_deny(result.reason)  # hosts without confirmation must deny
```

Full evidence set:

```python
result = client.evaluate_tool_call(
    conversation_id="session_123", name="send_email", kind="network",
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

## Delta mapping and kinds

`delta` accepts `{"role": "user" | "assistant", "content": "...", "id"?}` for only new entries since the last `cursor`:

| Friendly entry | Wire entry                                                                                |
| -------------- | ----------------------------------------------------------------------------------------- |
| `user`         | `{"kind": "user", "source": "root_user", "text": ...}` — authoritative root-user evidence |
| `assistant`    | `{"kind": "assistant", "text": ...}`                                                      |

Keep `conversation_id` stable; the server merges delta with the durable trace window (ingestion required). Kinds: `shell`, `file_write`, `network`, `mcp`, `terminal_input`, `permissions`, `native_tool` (default; use only when no specific kind fits). `tool_call`/`tool_output` history, non-root sources (`parent_agent`, `automation`), or compaction flags use raw `evaluate`.

## Result fields

Both methods return an `EvaluateResult` dataclass with snake_case fields. In `audit` mode `decision` is `allow` while `would_block`/`would_ask` report enforcement; `not_evaluated` is never an allow.

| Field                       | Meaning                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| `decision`                  | `allow`, `deny`, or `ask`.                                                                     |
| `reason`                    | Client-safe explanation.                                                                       |
| `decision_source`           | `rule`, `model`, `fallback`, or `none`.                                                        |
| `review_id`                 | Stable review identity (`evaluationId`).                                                       |
| `cursor`                    | Opaque watermark to pass as `cursor=` next call.                                               |
| `status`                    | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                             |
| `duration_ms`               | Server review time in ms.                                                                      |
| `mode`                      | `off`, `audit`, or `enforce`.                                                                  |
| `would_block` / `would_ask` | Enforcement-equivalent results; relevant in `audit`.                                           |
| `assessment`                | `Assessment` (`outcome`, `risk_level`, `user_authorization`, `p_deny`, `rationale`) or `None`. |
| `rule`                      | Deciding `Rule` or `None`.                                                                     |
| `failure`                   | `Failure` (`kind`, `retryable`, `message`) or `None`.                                          |
| `not_evaluated_reason`      | Present when `status` is `not_evaluated`.                                                      |
| `raw`                       | Complete original response dictionary.                                                         |

Convenience properties: `result.allowed`, `result.denied`, `result.requires_confirmation`.

## Raw envelope

Send an already-built wire envelope unchanged to `evaluate` (the exact `POST /v1/guard` contract; [reference](../api/guardrail-evaluation.md)):

```python
result = client.evaluate({
    "source": "dsh", "conversationId": "session_123", "cursor": previous_cursor,
    "delta": [{"kind": "user", "source": "root_user", "text": "List the directory."}],
    "toolCall": {"kind": "shell", "name": "Bash", "arguments": {"command": "ls"}},
})
```

## Errors and timeouts

```python
from provon import ProvonAPIError, ProvonNetworkError, ProvonTimeout
try:
    result = client.evaluate_tool_call(name="Bash", arguments={"command": "..."})
except ProvonAPIError as exc:      # status_code, code, field, message
    ...
except ProvonTimeout:             # after `timeout` seconds (default 8)
    ...
except ProvonNetworkError:        # connection failures
    ...
```

`ProvonAPIError.code` is e.g. `FORBIDDEN` / `INVALID_REQUEST`; canonical and flat error bodies are parsed. Set `timeout` above the server review deadline and below your host hook timeout. A missing key or `401`/`403` must always deny; HTTP `200` with `status="failed"` is not an allow.

## Troubleshooting

| Symptom                      | Cause                                      | Fix                                             |
| ---------------------------- | ------------------------------------------ | ----------------------------------------------- |
| `ProvonTimeout`              | `timeout` below review time or slow origin | Raise `timeout`; verify `base_url`.             |
| `ProvonNetworkError`         | Unreachable `base_url`                     | Check network; use the self-hosted origin.      |
| `ProvonAPIError` `FORBIDDEN` | Missing `guard:invoke`                     | Default-capability key; deny the action.        |
| `status == "failed"`         | Server evaluation error                    | Inspect `failure`; fail closed for risky calls. |

Transport failures need an explicit fail mode; hooks use matching `open`/`closed` behavior in [Agent Hooks](./agent-hooks.md).

## Next

<CardGrid columns="3">
  <Card title="Guard API" icon="plug" href="./guard-api.md" desc="The raw HTTP contract and response shape."/>
  <Card title="TypeScript SDK" icon="terminal" href="./typescript-sdk.md" desc="The same workflow in TypeScript."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="Dependency-free Go client with contexts."/>
</CardGrid>
