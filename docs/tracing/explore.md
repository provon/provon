---
description: Read traces in the Workbench and CLI — the Sessions drawer, Trajectory and Tree views, user activity, search, and the check investigation flow.
updated: 2026-12-29
---

# Explore traces

Move from a symptom to the **first unexpected operation**, then expand to the whole conversation
when the cause crosses trace boundaries.

```mermaid
flowchart LR
  S["Symptom · widget / finding / task"] --> L["Sessions drawer"]
  L --> D["Trace · Trajectory"] --> T["Tree · span forest"]
  D --> U["User view"]
```

Traces have no standalone page. One **Sessions drawer** opens over the current view and keeps
an internal view stack — Sessions → Trace → User. **Back** returns to the previous view with its filters
intact; **Close** dismisses the drawer. Programmatic read-back:
[Tracing CLI](../cli/traces.md) · [Trace read API](../api/traces.md).

> [!NOTE]
> An empty list means no retained records match the filter/time range — not that the system is
> healthy. Check [intake prerequisites](./index.md#evidence-prerequisites) first.

## Where traces open

| Entry point                                    | Opens                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| Task detail → run trace                        | Trajectory / Tree inline for the run's conversation; a User ID opens the user view |
| Dashboard query widget (spans, conversations)  | Sessions filtered by the widget's dimensions, metric semantics, and time range     |
| Dashboard **Search** widget                    | Sessions for the chosen search scope                                               |
| Dashboard system map → Traces                  | Sessions for the project                                                           |
| **Settings → Rules → Guardrails** rule hits    | Sessions filtered by that rule                                                     |
| **Findings** evidence or affected conversation | Trace view for that conversation, starting in **Trajectory**                       |
| **Memory** citation                            | Trace view anchored at the cited conversation                                      |

Findings widgets on the Dashboard navigate to Findings instead of the Sessions list.

## Sessions

The list shows one row per conversation: conversation id, start time, duration, turn count, model,
token totals (input, output, reasoning, cache), cost, and user identity. Narrow it with the search
box, time range, facets, and typed filters. Open a row for its **Trajectory**; a **User ID** pushes
the user view.

## Trajectory and Tree

**Trajectory** is the first, default view — every turn across all traces sharing
`gen_ai.conversation.id` or an alias. **Tree** shows the causal span forest of every trace in the
conversation (one root per turn):

```text
invoke-agent
|-- retrieve-context
|-- generate-plan
|-- execute-tool
`-- verify-answer
```

Select a span for status, timing, attributes, resource attributes, events, retained content, and
attachments. Use the toolbar to search spans, expand or collapse branches, toggle metrics, and step
through a trajectory (`J` / `K`).

Scoped to a conversation, **Tree** shows the span forest of every trace — views never silently
narrow to one trace. Use it when the run depends on an earlier constraint, prior tool result,
another participant's handoff, a later recovery, or several turns for one outcome. If related turns
split, fix the identity — do not merge in the UI.

## User view

Aggregates by observed `user.id` — your app's users, not Provon workspace members. The user view
lists that user's conversations over their observed activity window; open a row to push a trace
view. Observed user data is subject to your privacy policy and retention window.

## Search

| Search type                    | Matches                             |
| ------------------------------ | ----------------------------------- |
| `trace-id` / `span-id`         | Exact identities                    |
| `user-id`                      | Observed user                       |
| `conversation-id`              | Conversation identity               |
| `span-name` / `operation-name` | Span name / `gen_ai.operation.name` |
| `content` / `input` / `output` | Retained searchable content         |

Combine identity, content, level, structured filters, and a bounded range. Levels: `ok`, `error`,
`unknown`; error text without `ERROR` status may not match `error`.

## CLI read-back

| Command                                              | Use                                                         |
| ---------------------------------------------------- | ----------------------------------------------------------- |
| `provon traces list`                                 | Recent traces for the range                                 |
| `provon traces search <term> --search-type <type>`   | Search by the types above                                   |
| `provon traces get <traceId>`                        | One trace envelope                                          |
| `provon traces overview <traceId>`                   | Summary metadata                                            |
| `provon traces summarize <traceId>`                  | Duration, spans, errors, tokens, cost, slow ops (no checks) |
| `provon traces export <traceId> --out <dir>`         | Bundle for offline `provon check`                           |
| `provon traces stats`                                | Aggregate counts for the range                              |
| `provon traces conversations`                        | Grouped conversation index                                  |
| `provon traces conversation-traces <conversationId>` | Traces in one conversation                                  |
| `provon traces users`                                | Observed user index                                         |
| `provon traces span <traceId> <spanId>`              | One span detail                                             |

## Investigation workflow

<Steps>
  <Step title="Find the candidate">
    Search id, error, latency, cost, user, operation, or content.
  </Step>
  <Step title="Locate the divergence">
    Open the trace; find the first unexpected span, not only the final error; inspect parent, inputs,
    result, status, retries, recovery.
  </Step>
  <Step title="Cross boundaries">
    Use Trajectory for evidence in other traces; attribute actions and the terminal answer to a
    participant.
  </Step>
  <Step title="Compare and export">
    Compare with any published Finding; export only for repo context or Agent review.
  </Step>
</Steps>

Do not infer causality from timestamps alone — parent ids, tool call ids, participant identity,
status, and ordered messages carry the chain.

## Read a trace for checks

| Question                          | Evidence                                          |
| --------------------------------- | ------------------------------------------------- |
| What was the bounded goal?        | Root input and conversation context               |
| Who owned each action?            | `gen_ai.agent.*` and parent structure             |
| What did model/tool receive?      | Input messages, tool arguments, retrieval query   |
| What did it return?               | Output messages, tool result, retrieved documents |
| Where did behavior first diverge? | Earliest unexpected span or event                 |
| Was it corrected later?           | Retry, fallback, verification, later participant  |
| What terminal claim was made?     | Root output and final participant output          |

A final error is not always the cause: a failed tool may be corrected while an earlier ignored
negative result stays decisive.

## Trace quality problems

| Symptom                      | Instrumentation problem                                |
| ---------------------------- | ------------------------------------------------------ |
| Flat list of model calls     | Missing orchestration and parent context               |
| Empty Input/Output cell      | Root input or output absent                            |
| Related turns split apart    | Missing/unstable conversation id                       |
| Several agents look like one | Missing `gen_ai.agent.id`                              |
| Retry shows only success     | Failed attempt overwritten                             |
| Error search misses a span   | Status not set to `ERROR`                              |
| Tool result unreadable       | Dropped, over-redacted, or payload-only                |
| Finding lacks evidence       | Goal, result, terminal answer, or conversation missing |

Fix the source with [Check-ready tracing](./best-practices.md).

## Limitations

Previews show one anchor message per trace; full payloads open on demand within retention bounds.
Search matches retained content only. Read views cannot recover spans the source never emitted.
The Workbench has no shareable URL for one conversation or trace — use the CLI or read API for
links and exports.

## Next

<CardGrid columns="3">
  <Card title="Trace model" icon="book-open" href="./trace-model.md" desc="Boundaries, ids, attributes."/>
  <Card title="Best practices" icon="flask-conical" href="./best-practices.md" desc="Make every trace check-ready."/>
  <Card title="CLI reference" icon="terminal" href="../cli/traces.md" desc="All traces commands and flags."/>
</CardGrid>
