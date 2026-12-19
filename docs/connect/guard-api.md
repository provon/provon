---
description: Call the Guard decision API directly over HTTP — POST /v1/guard returns allow, deny, or ask for a pending tool call.
updated: 2026-12-19
---

# Guard API

Send the **pending tool call as an evidence envelope** to `POST /v1/guard`, then enforce the returned `allow`, `deny`, or `ask` before the tool runs. [Agent Hooks](./agent-hooks.md) and the [SDKs](./sdks.md) call this same endpoint; the full wire contract is the [Guardrail Evaluation API](../api/guardrail-evaluation.md). Model-backed checks run server-side from **Settings → Models**; this API returns decisions and never proxies provider traffic.

```mermaid
flowchart LR
  A["Your runtime"] -->|"POST /v1/guard"| G["Provon"]
  G --> D{"Decision"}
  D -->|"allow"| R["Run tool"]
  D -->|"deny"| S["Stop"]
  D -->|"ask"| C["Confirm or deny"]
```

## Base URL and authentication

| Route              | Managed                    | Local Node                 |
| ------------------ | -------------------------- | -------------------------- |
| Guard decisions    | `https://api.provon.dev`   | `http://127.0.0.1:3000`    |
| Control / read API | `https://<your-origin>/v1` | `http://127.0.0.1:3000/v1` |

- `POST {base}/v1/guard` derives the project from the key scope — send no project id. Authenticate with `Authorization: Bearer <PROVON_API_KEY>`; the default key includes `guard:invoke`.
- Workbench sessions and project callers may use `POST {base}/v1/projects/<PROJECT_ID>/guard` (path must match the key scope). See [Authentication](../api/authentication.md).

## Evaluate a tool call

<Steps>
  <Step title="Post the pending call">
    Send the tool call plus only the new transcript entries (`delta`) for a stable `conversationId`:

    ```bash
    curl -sS "$PROVON_API_URL/v1/guard" \
      -H "Authorization: Bearer $PROVON_API_KEY" \
      -H "Content-Type: application/json" \
      -d '{
        "conversationId": "session_123",
        "delta": [{ "id": "msg_1", "kind": "user", "source": "root_user", "text": "Clean up the build directory." }],
        "toolCall": {
          "callId": "call_1", "kind": "shell", "name": "Bash",
          "arguments": { "command": "rm -rf build" },
          "cwd": "/repo",
          "justification": "The user asked to clean the build directory."
        }
      }'
    ```

  </Step>
  <Step title="Echo the cursor and enforce">
    Echo the response `cursor` on the next call for the same `conversationId`; the server merges `delta` with the retained trace window (trace ingestion is required). Then apply `decision`: `deny` never runs, `ask` opens confirmation (a host without one denies), `allow` proceeds, and `status=not_evaluated` is unchecked — never an allow.
  </Step>
</Steps>

The response carries `cursor`, `evaluationId`, `decision`, `reason`, `decisionSource` (`rule`, `model`, `fallback`, `none`), `status`, `durationMs`, and optional `assessment` / `rule`. In `audit` mode it returns `allow` with `wouldBlock` / `wouldAsk` reporting the enforcement-equivalent result. A deny is traced automatically through [Agent Hooks](./agent-hooks.md) and the [DSH plugin](./dsh.md); raw HTTP callers can upload the matching OTLP span via [OpenTelemetry](../tracing/opentelemetry.md).

## Errors and fail mode

The guard is synchronous with a 7s server review deadline; set your client timeout slightly longer (the Python SDK defaults to 8s). On transport failure or `401`/`403`, apply an explicit fail mode — hooks default to `open` and support `closed`; fail closed for high-risk SDK actions. An in-service policy failure returns HTTP `200` with `status=failed` and a project decision, not an allow.

| Symptom                            | Cause                              | Fix                                               |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `401` / `403`                      | Bad key or missing `guard:invoke`  | Use a default-capability project key.             |
| `400 INVALID_GUARD_REQUEST`        | Malformed envelope                 | Check fields against the API reference.           |
| `400 cursor … conversationId`      | Cursor reused across conversations | Echo a cursor only with its own `conversationId`. |
| `413 GUARD_PAYLOAD_TOO_LARGE`      | Body over 512 KiB                  | Send incremental `delta`; trim arguments.         |
| `503 SETTINGS_UNAVAILABLE`         | Settings could not load            | Retry; hooks apply their fail mode.               |
| `status: failed` / `not_evaluated` | Review error or no evaluation      | Inspect `failure`; apply your fail mode.          |

Envelope fields and limits: [Guardrail Evaluation API](../api/guardrail-evaluation.md).

## Next

<CardGrid columns="3">
  <Card title="TypeScript SDK" icon="plug" href="./typescript-sdk.md" desc="Typed evaluateToolCall and raw evaluate."/>
  <Card title="Python SDK" icon="terminal" href="./python-sdk.md" desc="Sync httpx client with snake_case models."/>
  <Card title="Go SDK" icon="cpu" href="./go-sdk.md" desc="Dependency-free, context-aware client."/>
</CardGrid>
