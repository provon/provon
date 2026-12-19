---
description: Trace multiple agents and distributed runs — separate traces vs one trace, conversation grouping, participant identity, handoffs, and header propagation.
updated: 2026-12-19
---

# Multi-agent tracing

Preserve two structures: the **physical execution** (who ran what, via trace/parent ids) and the
**logical conversation** (which runs serve one goal, via `gen_ai.conversation.id`). Don't collapse
them into one identifier.

```mermaid
flowchart LR
  C["conversation · repair-42"] --> A["Trace A · planner"]
  C --> B["Trace B · implementer"]
  C --> D["Trace C · reviewer"]
```

## Choose the topology

- **Independent runs → separate traces, one conversation id.** Default for independently scheduled,
  retried, resumed, or time-separated agents — durable workflows, queued handoffs, later turns, coding
  sessions. Keeps one participant's retries/answer from being mistaken for another's.
- **One distributed run → one trace.** Only when all participants share one bounded causal
  execution and W3C context propagates across every boundary. Each agent span still needs
  `gen_ai.agent.id` — a shared trace id is not attribution.

| Boundary                                   | Model                            |
| ------------------------------------------ | -------------------------------- |
| Synchronous child work, context propagated | Child span in same trace         |
| Queued/resumed/retried/later run           | New trace + same conversation id |
| New user turn, same interaction            | New trace + same conversation id |
| Unrelated goal/user                        | New trace + new conversation id  |

Never parent a span across trace ids — parent span ids are scoped to their trace.

## Participant identity

Set on every agent-owned span:

| Purpose           | Attribute                        | Guidance                                                           |
| ----------------- | -------------------------------- | ------------------------------------------------------------------ |
| Agent             | `gen_ai.agent.id`                | Stable behavior id (`planner`, `security-reviewer`, definition id) |
| Display / release | `gen_ai.agent.name` / `.version` | Human role / behavior release                                      |
| Workflow          | `gen_ai.workflow.name`           | Stable orchestration name                                          |

```ts
span.setAttribute('gen_ai.operation.name', 'invoke_agent');
span.setAttribute('gen_ai.agent.id', 'security-reviewer');
span.setAttribute('gen_ai.agent.name', 'Security Reviewer');
span.setAttribute('gen_ai.agent.version', '2026-08-01');
span.setAttribute('gen_ai.conversation.id', 'repair-42');
```

Never use process/request/generated span ids as agent ids. Instances of one behavior share an agent
id; instance identity goes in a separate operational attribute.

## Handoffs and tool ownership

A handoff is an `invoke_agent` span owned by the invoked participant: delegated goal in
`gen_ai.input.messages`, returned result in `gen_ai.output.messages`; synchronous handoffs keep the
parent link. For **async** handoff: end the delegating trace with the request → target starts a new
trace → reuse the conversation id → put the goal on the new root input → keep a correlation id as a
normal attribute. Keep names stable (`delegate-research`, `invoke-reviewer`), not protocol-encoded.

```mermaid
flowchart TD
  R["researcher"] --> Q["generate-query"]
  R --> F["search · attempt 1 ERROR"]
  R --> G["search · attempt 2 OK"]
  R --> S["generate-summary"]
```

One `execute_tool` span per attempt, nested under the requesting agent, with `gen_ai.tool.name`,
`gen_ai.tool.call.id`, `.arguments`, `.result`, and `ERROR` + `error.type` on failure. The parent
chain preserves the invoking agent; a shared call id doesn't replace it.

## Conversation identity

One id per goal: a chat thread, support case, Finding-to-review repair task, or workflow instance.
Preferred `gen_ai.conversation.id`; aliases `conversation.id`, `conversation_id`,
`provon.conversation_id`, `thread.id`, `thread_id`. Never use a global constant, the trace id copied
forward, the agent id, or an email.

## Context propagation

- **Sync:** propagate W3C `traceparent`; baggage only for bounded, non-sensitive values.
- **Queues/durable workflows:** keep origin trace/span ids in job metadata; start a new trace for an
  independent execution; carry conversation and agent ids explicitly; keep enqueue/dequeue/retry/DLQ
  facts visible.

> [!WARNING]
> Provon projects trace ids, parent ids, events, and attributes — **not OTel span links**. Don't rely
> on links alone for attribution or causality.

## Model-call headers

```bash
-H "x-otel-gen-ai-conversation-id: repair-42" \
-H "x-otel-gen-ai-agent-id: security-reviewer" \
-H "x-otel-gen-ai-agent-name: Security Reviewer" \
-H "x-otel-gen-ai-agent-version: 2026-08-01" \
-H "x-otel-gen-ai-workflow-name: repair-workflow"
```

| Header                                                                                                 | Normalized attribute                                                |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `x-otel-gen-ai-conversation-id`                                                                        | `gen_ai.conversation.id` (preferred)                                |
| `x-session-id`, `x-session-affinity`, `x-client-request-id`, `session_id`                              | conversation-id aliases                                             |
| `x-otel-gen-ai-agent-id` / `-name` / `-version`                                                        | `gen_ai.agent.id` / `.name` / `.version`                            |
| Agent name fallback                                                                                    | Parsed from `User-Agent` when `-name` absent                        |
| `x-otel-gen-ai-workflow-name`                                                                          | `gen_ai.workflow.name`                                              |
| `x-otel-user-id`, `x-otel-user-hash`, `x-otel-user-name`, `x-otel-user-full-name`, `x-otel-user-email` | `user.id`, `user.hash`, `user.name`, `user.full_name`, `user.email` |

The model path sees only the model boundary — no application tool/handoff/queue/verification spans;
use direct OTLP for the orchestration tree. Guardrail facts exist only when the call really reaches
the model path. Mixing many aliases can shadow values — send the preferred header explicitly.

## Failure and recovery

Keep failures local to the participant and never mark the conversation successful because a later
agent answered: preserve the failed span + error/result, later recovery as separate span/trace, each
participant's terminal output, and the final workflow outcome. This distinguishes execution failure,
ignored negative result, failed handoff, and false success.

## Checklist

- [ ] Independent runs have own traces; related traces share one conversation id; every agent span has a behavior-based `agent.id`.
- [ ] No parent id crosses traces; handoff goals/results retained; tool spans nested and attempts distinct.
- [ ] Final answer attributable to one participant; no unrelated goals merged; diagnosis doesn't depend on span links.

## Next

<CardGrid columns="3">
  <Card title="Trace model" icon="book-open" href="./trace-model.md" desc="Boundaries and vocabulary."/>
  <Card title="Production" icon="server" href="./production.md" desc="Sampling across conversations."/>
  <Card title="Attributes" icon="book-marked" href="../api/tracing-attributes.md" desc="Header/field normalization."/>
</CardGrid>
