# Provon Python SDK

Official Python client for the [Provon](https://provon.dev) Guardrail Evaluation
API. Evaluate a tool call **before** an agent executes it and get a synchronous
`allow` / `deny` / `ask` decision.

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

from provon import Provon

client = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    base_url="https://api.provon.dev",  # the default
    timeout=8.0,
)

result = client.evaluate_tool_call(
    name="bash",
    kind="shell",  # defaults to "native_tool"
    arguments={"command": "npm test"},
    transcript=[{"role": "user", "content": "Run the test suite"}],
)

print(result.decision)  # "allow" | "deny" | "ask"
print(result.reason)
```

Map the decision to your host's action flow:

```python
if result.decision == "deny":
    raise PermissionError(result.reason)
if result.decision == "ask":
    # Route through your host's confirmation UI.
    ...
```

## Friendly API: `evaluate_tool_call`

```python
result = client.evaluate_tool_call(
    name="bash",
    kind="shell",
    arguments={"command": "rm -rf build"},
    call_id="call_2",
    cwd="/repo",
    justification="The user asked to clean the build directory.",
    session_id="session_123",
    source="claude",  # claude | codex | cursor | opencode | dsh | pi
    transcript=[
        {"role": "user", "content": "Clean up the build directory."},
        {"role": "assistant", "content": "I will inspect it first."},
    ],
    runtime={"sandbox_mode": "workspace-write", "network": "restricted"},
    agent={"origin": "main", "delegation_depth": 0},
    workspace={"cwd": "/repo", "git_branch": "feat/clean-build"},
    project_instructions=[{"path": "/repo/AGENTS.md", "text": "..."}],
)
```

The friendly transcript is mapped to the server wire shape automatically:

- `{"role": "user", "content": ...}` → `{"kind": "user", "source": "root_user", "text": ...}`
- `{"role": "assistant", "content": ...}` → `{"kind": "assistant", "text": ...}`

The `kind` values are `shell`, `file_write`, `network`, `mcp`,
`terminal_input`, `permissions`, and `native_tool` (the default). Use
`native_tool` only when no more specific kind fits.

## Raw envelope: `evaluate`

If you already build the full evidence envelope (for example with
`tool_call` / `tool_output` transcript entries or conditional `mcp` /
`network` blocks), send it directly:

```python
result = client.evaluate(
    {
        "stage": "pre_tool_use",
        "source": "dsh",
        "session_id": "session_123",
        "conversation": {"transcript": [...]},
        "pending_tool_call": {
            "kind": "shell",
            "name": "Bash",
            "arguments": {"command": "ls"},
        },
    }
)
```

The envelope is posted unchanged to `POST /v1/guardrails/evaluate`.

## Result

`evaluate_tool_call` and `evaluate` return an `EvaluateResult` dataclass with
snake_case fields mirroring the API response:

| Field                  | Description                                                        |
| ---------------------- | ------------------------------------------------------------------ |
| `decision`             | `allow`, `deny`, or `ask`.                                         |
| `reason`               | Client-safe explanation.                                           |
| `review_id`            | Stable review identity.                                            |
| `status`               | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`. |
| `mode`                 | `off`, `audit`, or `enforce`.                                      |
| `call_id`              | Echo of the reviewed action id.                                    |
| `action_hash`          | Server-computed hash of the action.                                |
| `matched`              | Whether a rule or assessment threshold matched.                    |
| `would_block`          | Enforcement-equivalent block result (relevant in `audit` mode).    |
| `would_ask`            | Enforcement-equivalent ask result.                                 |
| `decision_source`      | `rule`, `model`, `fallback`, or `none`.                            |
| `assessment`           | `Assessment` dataclass or `None`.                                  |
| `rule`                 | Deciding `Rule` dataclass or `None`.                               |
| `failure`              | `Failure` dataclass or `None`.                                     |
| `duration_ms`          | Server-side review time.                                           |
| `not_evaluated_reason` | Present when `status` is `not_evaluated`.                          |
| `raw`                  | The complete original response dictionary.                         |

Convenience properties: `result.allowed`, `result.denied`,
`result.requires_confirmation`.

> A `not_evaluated` response is **not** a policy allow. Treat it as unguarded
> only when your own risk posture permits it.

## Error handling

```python
from provon import (
    Provon,
    ProvonAPIError,
    ProvonNetworkError,
    ProvonTimeout,
)

try:
    result = client.evaluate_tool_call(name="bash", arguments={...})
except ProvonAPIError as exc:
    # HTTP non-2xx: exc.status_code, exc.code, exc.field, str(exc)
    print(exc.status_code, exc.code, exc.field, exc)
except ProvonTimeout:
    ...
except ProvonNetworkError:
    ...
```

`ProvonAPIError` exposes `status_code`, `code`, `message`, and `field`. Both
the canonical `{"error": {"code", "message", "details": {"field"}}}` body and
the flat `{"code", "message"}` body are parsed.

## Resource cleanup

Use the client as a context manager to close the underlying `httpx` client:

```python
with Provon(api_key=...) as client:
    result = client.evaluate_tool_call(name="bash")
```

## Development / tests

```bash
pip install httpx pytest
pytest -q
```

Tests use `httpx.MockTransport` and make no real network requests.

## License

MIT
