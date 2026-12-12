---
description: 'Call the Guard decision API directly over HTTP: POST /v1/guardrails/evaluate returns allow, deny, or ask for a pending tool call.'
updated: 2026-12-12
---

# Guard API

The Guard API is the direct-HTTP integration for the decision layer. You send the **pending tool
call as an evidence envelope** and apply the returned `allow`, `deny`, or `ask` decision before the
tool executes. The installed [Agent Hooks](./agent-hooks.md) and the official
[SDKs](./sdks.md) call this same endpoint; the full wire contract lives in the
[Guardrail Evaluation API](../api/guardrail-evaluation.md) reference.

For model-call traffic (routing chat completions through guardrails), use the separate
[OpenAI-compatible model endpoint](./model-endpoint.md).

## Base URL and authentication

| Route group          | Managed base URL                      | Local Node base URL        |
| -------------------- | ------------------------------------- | -------------------------- |
| Guard decisions      | `https://api.provon.dev`              | `http://127.0.0.1:3000`    |
| Control and read API | `https://<your-provon-api-origin>/v1` | `http://127.0.0.1:3000/v1` |

The guard decision path is `POST {base}/v1/guardrails/evaluate`. Authenticate every request with
a project API key:

```http
Authorization: Bearer <PROVON_API_KEY>
```

See [Authentication](../api/authentication.md) for key capabilities and session credentials. The
default project key contains both `guardrails:evaluate` and `gateway:invoke`.

## Evaluate a tool call

Send the pending tool call with enough transcript evidence for the policy and model reviewers:

```bash
curl -sS "$PROVON_API_URL/v1/guardrails/evaluate" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "stage": "pre_tool_use",
    "source": "sdk",
    "pending_tool_call": {
      "call_id": "call_1",
      "kind": "shell",
      "name": "Bash",
      "arguments": { "command": "rm -rf build" },
      "cwd": "/repo",
      "justification": "The user asked to clean the build directory."
    },
    "conversation": {
      "transcript": [
        { "kind": "user", "source": "root_user", "text": "Clean up the build directory." }
      ]
    }
  }'
```

The response carries `decision` (`allow`, `deny`, `ask`), `reason`, `decisionSource`
(`rule`, `model`, `fallback`, or `none`), `reviewId`, `status`, `durationMs`, and an optional
`assessment` and `rule`. In `audit` mode the decision is `allow` while `would_block` and
`would_ask` report the enforcement-equivalent result.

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
| Model chat traffic                  | [Model endpoint](./model-endpoint.md) |

For the complete route catalog, capabilities, and conventions, continue to the
[API reference](../api/index.md).
