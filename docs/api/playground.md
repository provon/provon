---
description: REST reference for the Playground comparison canvas — playgrounds, agents, tools, streaming executions and events, plus instant chat, agent, and decision endpoints, limits, and errors.
updated: 2026-12-19
---

# Playground API

Manages project-scoped model comparison canvases. A Playground holds durable **Agents** (one per
comparison column), and each Agent can launch immutable **Executions**. Every Agent execution runs
model calls through the Gateway and inherits Gateway routing, guardrails, and trace capture.

> [!NOTE]
> Playground model traffic uses the same Gateway resolution as production traffic; it does not
> accept caller-supplied upstream model credentials.

All routes are project-qualified under `/v1/projects/:projectId/playgrounds`.

| Operation                                                     | API key capability | Signed-in permission |
| ------------------------------------------------------------- | ------------------ | -------------------- |
| Reads (playgrounds, agents, executions, tools)                | `workspace:read`   | `project:data:read`  |
| Writes (create/update/delete, run, cancel, instant endpoints) | `models:manage`    | `project:data:write` |

## Objects and route map

| Object       | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| `Playground` | Comparison canvas with a `label` and a canvas-wide enabled-tool set  |
| `Agent`      | Durable editable column: `model`, request template, execution limits |
| `Execution`  | One immutable Agent attempt with an append-only event trace          |

| Method   | Path                                                        | Purpose                                                  |
| -------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| `GET`    | `/playgrounds`                                              | List Playgrounds (`{ playgrounds }`)                     |
| `POST`   | `/playgrounds`                                              | Create (`201 { playground }`)                            |
| `GET`    | `/playgrounds/:playgroundId`                                | Read with Agents (`{ playground, agents }`)              |
| `PATCH`  | `/playgrounds/:playgroundId`                                | Update `label` / `enabled_tool_names` (`{ playground }`) |
| `DELETE` | `/playgrounds/:playgroundId`                                | Delete (`{ ok: true }`)                                  |
| `GET`    | `/playgrounds/tools`                                        | Tools the caller can invoke                              |
| `GET`    | `/playgrounds/:playgroundId/tools`                          | Tools available to this canvas                           |
| `POST`   | `/playgrounds/:playgroundId/agents`                         | Create an Agent (`201 { agent }`)                        |
| `PATCH`  | `/playgrounds/:playgroundId/agents/:agentId`                | Update model/request/limits (`{ agent }`)                |
| `DELETE` | `/playgrounds/:playgroundId/agents/:agentId`                | Delete an Agent (`{ ok: true }`)                         |
| `GET`    | `/playgrounds/:playgroundId/agents/:agentId/executions`     | List Executions (`{ executions }`)                       |
| `POST`   | `/playgrounds/:playgroundId/agents/:agentId/executions`     | Start Execution; SSE event stream                        |
| `GET`    | `/playgrounds/:playgroundId/executions/:executionId`        | Read Execution + events (`{ execution, events }`)        |
| `POST`   | `/playgrounds/:playgroundId/executions/:executionId/cancel` | Cancel a running Execution (`{ ok: true }`)              |
| `POST`   | `/playgrounds/instant-executions`                           | Stateless Gateway `/chat/completions` passthrough        |
| `POST`   | `/playgrounds/instant-agent-executions`                     | One tool-aware run; SSE, nothing persisted               |
| `POST`   | `/playgrounds/instant-decisions`                            | Stateless typed decision request via `/decisions`        |

## Playgrounds

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/playgrounds" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{"label": "Compare reasoning models", "enabled_tool_names": ["web_search"]}'
```

`enabled_tool_names` is canvas-scoped: every Agent runs against the same tool set, so columns differ
only in model and request; omit it for the deployment default. PATCH requires at least one of
`label` or `enabled_tool_names` (`400` otherwise).

## Agents

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/playgrounds/$PLAYGROUND_ID/agents" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-5-mini",
    "request": {
      "system_prompt": "You are a helpful assistant.",
      "messages": [{ "role": "user", "content": "What is 2 + 2?" }],
      "params": { "temperature": 0.5, "max_tokens": 256 }
    }
  }'
```

| Field              | Type   | Notes                                                                                             |
| ------------------ | ------ | ------------------------------------------------------------------------------------------------- |
| `model`            | string | Required; any Gateway-resolvable model such as `openai/gpt-5-mini`                                |
| `request`          | object | `system_prompt`, `messages`, `params`; omitted/empty normalizes to `{ messages: [], params: {} }` |
| `execution_limits` | object | Bounds on steps, tool calls, duration, tool output                                                |

`messages` use `{ "role": "system"|"user"|"assistant", "content": "..." }`; other roles or
non-string content are dropped. `params` accepts only `temperature`, `top_p`, and `max_tokens`, each
a finite number or `null`.

### Execution limits

Invalid values fall back to the default; integers are clamped to the range.

| Field                   | Default  | Range         |
| ----------------------- | -------- | ------------- |
| `max_steps`             | `8`      | `1–32`        |
| `max_tool_calls`        | `12`     | `0–64`        |
| `timeout_ms`            | `120000` | `1000–600000` |
| `max_tool_result_chars` | `50000`  | `1000–200000` |

## Executions and events

Starting an Execution streams SSE (`event: <kind>\ndata: <json>`); a final `done` event carries the
finished Execution record.

```mermaid
sequenceDiagram
  C as Client
  A as Agent service
  G as Gateway
  C->>A: POST .../executions
  A-->>C: execution.started
  loop Each model/tool step
    A->>G: Model call (routed, guarded, traced)
    G-->>A: Completion / tool calls
    A-->>C: model.* / tool.call.* / assistant.output
  end
  A-->>C: execution.completed/failed/limit_reached/cancelled
  A-->>C: done (Execution record)
```

| Event kind                                                       | Meaning                                                  |
| ---------------------------------------------------------------- | -------------------------------------------------------- |
| `execution.started`                                              | Run began                                                |
| `model.started` / `model.completed`                              | One model call started/finished                          |
| `tool.call.started` / `tool.call.completed` / `tool.call.failed` | Tool loop progress                                       |
| `assistant.output`                                               | Assistant text delta/output                              |
| `execution.completed`                                            | Run finished with output                                 |
| `execution.failed`                                               | Run failed                                               |
| `execution.limit_reached`                                        | A configured execution limit was hit (includes `reason`) |
| `execution.cancelled`                                            | Cancel requested                                         |
| `done`                                                           | Final event; data is the finished `Execution`            |

Statuses: `queued` · `running` · `completed` · `failed` · `cancelled` · `limit_reached`. The record
exposes a snapshot (`model`, `request`, `tools`, `limits`), metrics (`model_calls`, `tool_calls`,
`duration_ms`), `final_output`, and `error`. Cancel aborts the active run and always returns
`{ ok: true }`, even without a local controller.

## Instant execution (chat passthrough)

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/playgrounds/instant-executions" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-5-mini",
    "request": {
      "messages": [{ "role": "user", "content": "What is 2 + 2?" }],
      "params": { "max_tokens": 256 }
    },
    "stream": true
  }'
```

Body: top-level `model` (required), `request: { system_prompt?, messages, params }`, optional
`stream: true`. `system_prompt` is folded into messages and `params` spread onto the Gateway
`/chat/completions` request. The raw Gateway response (status and headers included) is returned;
`stream: true` yields upstream SSE. Failures return `502 gateway_execution_failed`.

## Instant agent execution (tools)

For a one-off tool-aware run where the tool loop executes server-side but nothing is persisted:

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/playgrounds/instant-agent-executions" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-5-mini",
    "request": { "messages": [{ "role": "user", "content": "What is on my calendar today?" }] },
    "enabled_tool_names": ["list_calendar_events"]
  }'
```

`enabled_tool_names` is filtered against the tools the caller can invoke; unknown names are ignored.
The SSE stream uses the same event kinds as a persisted Agent execution. The final `done` event
carries a throwaway summary with `status`, `final_output`, `error`, and `metrics`; no record is
stored.

## Instant decision

The Decision trial uses the same stateless pattern for typed decision models. Envelope is
`{ model, request }` where `request` is a System One body `{ state?, questions }`; the Gateway routes
it to `/v1/decisions`.

```bash
curl -X POST "$PROVON_API_URL/projects/$PROJECT_ID/playgrounds/instant-decisions" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "liquid/d1.2",
    "request": {
      "state": "Payouts have been failing for three days.",
      "questions": { "urgent": { "type": "noul", "instructions": "Does this convey urgency?" } }
    }
  }'
```

`model` and `request.questions` (an object) are required. The response is the Gateway decision
response `{ model, answers, usage }` and is not streamed. Gateway failures return
`502 gateway_execution_failed`; validation errors from the provider pass through with their original
status.

## Errors

Playground errors use the common structured envelope or a compact `{ error, message }` body.

| Status | Meaning                                                                                |
| ------ | -------------------------------------------------------------------------------------- |
| `400`  | Invalid request body, missing `model`/`request`, or no updatable field                 |
| `401`  | Missing or invalid credential                                                          |
| `403`  | Credential lacks `models:manage` / `workspace:read` or the matching project permission |
| `404`  | Playground, Agent, or Execution not found (or wrong Playground ownership)              |
| `502`  | Gateway execution failed (`gateway_execution_failed`)                                  |

## Related

- [API overview](./index.md) · [Workspace API](./workspace.md) · [Authentication](./authentication.md)
- [Trace Read API](./traces.md) · [Model Pricing API](./model-pricing.md)
