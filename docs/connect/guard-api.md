---
description: 'Call the Guard decision API directly over HTTP: POST /v1/eval returns allow, deny, or ask for a pending tool call.'
updated: 2026-12-12
---

# Guard API

The Guard API is the direct-HTTP integration for the decision layer. You send the **pending tool
call as an evidence envelope** and apply the returned `allow`, `deny`, or `ask` decision before the
tool executes. The installed [Agent Hooks](./agent-hooks.md) and the official
[SDKs](./sdks.md) call this same endpoint; the full wire contract lives in the
[Guardrail Evaluation API](../api/guardrail-evaluation.md) reference.

Model-backed checks used by guardrails run server-side with a model configured in Workbench
**Settings → Models**; this API itself returns the decision and does not proxy provider traffic.

## Base URL and authentication

| Route group          | Managed base URL                      | Local Node base URL        |
| -------------------- | ------------------------------------- | -------------------------- |
| Guard decisions      | `https://api.provon.dev`              | `http://127.0.0.1:3000`    |
| Control and read API | `https://<your-provon-api-origin>/v1` | `http://127.0.0.1:3000/v1` |

The guard decision path is `POST {base}/v1/eval`. The project is derived from the project API key's
scope, so callers must not send a project id in the path or body. Authenticate every request with
the key:

```http
Authorization: Bearer <PROVON_API_KEY>
```

Signed-in Workbench users and explicit project-scoped callers can instead use
`POST {base}/v1/projects/<PROJECT_ID>/eval`; API keys may call that route too, but the path must
match the key's project scope. API-key integrations (curl, SDKs, CLI, hooks) should use `/v1/eval`.

See [Authentication](../api/authentication.md) for key capabilities and session credentials. The
default project key contains `evaluations:invoke`.

## Evaluate a tool call

Send the pending tool call with only the new transcript entries (`delta`) for a stable
`conversationId`; the server merges them with the retained trace window (trace ingestion is
required and is the durable store). Echo the returned `cursor` on the next call:

```bash
curl -sS "$PROVON_API_URL/v1/eval" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "stage": "tool_call_pre",
    "conversationId": "session_123",
    "delta": [
      { "id": "msg_1", "kind": "user", "source": "root_user", "text": "Clean up the build directory." }
    ],
    "toolCall": {
      "callId": "call_1",
      "kind": "shell",
      "name": "Bash",
      "arguments": { "command": "rm -rf build" },
      "cwd": "/repo",
      "justification": "The user asked to clean the build directory."
    }
  }'
```

The response carries `cursor`, `evaluationId`, `decision` (`allow`, `deny`, `ask`), `reason`,
`decisionSource` (`rule`, `model`, `fallback`, or `none`), `status`, `durationMs`, and an optional
`assessment` and `rule`. In `audit` mode the decision is `allow` while `wouldBlock` and
`wouldAsk` report the enforcement-equivalent result.

## Enforce the decision

Your client must act on the decision:

- `deny` — never execute the call.
- `ask` — open a confirmation flow; a host without one must deny.
- `allow` — proceed.
- Treat `status=not_evaluated` as unchecked rather than as an allow.

A deny is recorded as a guard trace when the call comes through [Agent Hooks](./agent-hooks.md) or
the [DSH plugin](./dsh.md). A raw HTTP/SDK integration receives the decision directly and can
ingest the matching OTLP span itself; see [OpenTelemetry](../tracing/opentelemetry.md).

## Fail mode and timeouts

- The guard API is synchronous with a server-side review deadline. Set a client timeout slightly
  longer than the server budget (the Python SDK defaults to 8 seconds).
- On transport failure or a `401`/`403`, enforce an explicit fail mode. Hooks default to `open`
  and support `closed`; SDK callers should decide per risk posture and fail closed for high-risk
  actions.
- A policy evaluation that fails inside the service still returns HTTP `200` with
  `status=failed` and a project-configured decision; do not treat that as an unconditional allow.

The complete envelope, limits, error codes, and trust rules are in the
[Guardrail Evaluation API](../api/guardrail-evaluation.md).

## Choose a client

| Situation                           | Use                                   |
| ----------------------------------- | ------------------------------------- |
| curl, shell, or a non-SDK language  | This page                             |
| TypeScript/Node application         | [TypeScript SDK](./typescript-sdk.md) |
| Python application or agent runtime | [Python SDK](./python-sdk.md)         |
| Go application or agent runtime     | [Go SDK](./go-sdk.md)                 |
| Coding-agent local tool calls       | [Agent Hooks](./agent-hooks.md)       |
| DeepSeek Harness                    | [DSH plugin](./dsh.md)                |

For the complete route catalog, capabilities, and conventions, continue to the
[API reference](../api/index.md).
