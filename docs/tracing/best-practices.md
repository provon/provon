---
description: How to instrument traces that survive diagnosis — boundaries, stable names, causality, participant identity, content bounds, and a review checklist.
updated: 2026-12-19
---

# Diagnosis-ready tracing

A valid OTel trace can still be too weak for diagnosis. Provon needs enough structured evidence to
reconstruct goal, path, failure, recovery, and outcome without guessing from raw logs.

```mermaid
flowchart LR
  R["One real run"] --> C["Capture complete"]
  C --> V["Compare in Workbench"]
  V --> F["Fix boundaries & evidence"]
  F --> D["Run diagnostic Rule"]
  D --> R
```

Start after your [first trace](../get-started/quickstart.md). Boundaries: [Trace model](./trace-model.md);
fields: [Attribute reference](../api/tracing-attributes.md).

## What good evidence means

- A healthy run can legitimately produce **no Finding** — expected, not a fault.
- Rules run only when enabled and the conversation has settled past the idle delay.
- A confirmed Finding is an evidence-backed review decision, not mathematical proof.
- Closing a repair does not prove the fix — see [repair semantics](../findings/repair-handoff.md).
- Guardrail outcomes exist only on real calls through a connected boundary; local traces cannot show them.

## Instrument one run first

1. Pick a run with a clear goal, at least one model call, and one tool/retrieval step — include a
   failure or negative result if possible.
2. Capture it completely, open it in the Workbench, and compare against the real execution.
3. Fix missing boundaries, ownership, inputs, results, and errors.
4. Confirm the Trajectory view tells the same story across turns.
5. Run the relevant diagnostic Rule and inspect the evidence it can support.

One complete trace is a better integration test than thousands of model-only records.

## Boundaries and root span

- One trace per agent run, turn, user-to-answer request, or defined workflow; new trace per later
  turn with a stable `gen_ai.conversation.id`. Long-lived traces are hard to flush, sample, inspect,
  and retry, and obscure which turn failed.
- The root must answer at a glance: what goal entered, what answer/action left, did the run complete.
  Put user/assistant content in `gen_ai.input.messages` / `gen_ai.output.messages`.
- Don't let an HTTP server span be the only root — the agent operation must be identifiable.

## Names are a query contract

Use stable verb-first names: `invoke-support-agent`, `classify-intent`, `retrieve-policy`,
`execute-refund-check`, `generate-answer`, `verify-answer`.

| Avoid                     | Prefer                                      |
| ------------------------- | ------------------------------------------- |
| `request-01J7...`         | `invoke-support-agent`                      |
| `gpt-5-mini-call`         | `generate-answer` + `gen_ai.request.model`  |
| `search-retry-2`          | `search-knowledge-base` + `retry.number=2`  |
| `tool-user-123-order-456` | `execute-order-lookup` + bounded attributes |

## Capture facts, not conclusions

Record objective evidence on the owning span: model/provider, driving messages, tool arguments and
actual results, retrieved documents or bounded references, token/cost/latency, status and
`error.type`, retry/recovery spans, final answer or explicit non-completion. Never write derived
labels like `hallucinated=true` or `root_cause=bad_prompt` as observed facts — Rules derive those and
publish Findings.

## Preserve causality

```text
invoke-agent
|-- retrieve-context
|-- generate-plan
|-- execute-tool attempt=1 status=ERROR
|-- execute-tool attempt=2 status=OK
`-- verify-answer
```

- Propagate W3C trace context across services and queues.
- Keep every failed attempt; never replace it with the success.
- Correlate a call with its result via the same `gen_ai.tool.call.id`.
- Failed spans get `ERROR` + stable `error.type`; verification stays after the action.
- Timestamps order events; parent ids, call ids, and participant identity carry causality.

## Attribute every participant

Set `gen_ai.agent.id` (plus `.name` / `.version` when available) on every agent-owned span. Do not
flatten agents into one anonymous orchestration span — diagnosis must distinguish delegator, actor,
and final answerer. Patterns: [Multi-agent](./multi-agent.md).

## Keep useful evidence, cut noise

Keep spans that change understanding: agent/workflow boundaries, inference, retrieval, tools, side
effects, verification, retry/fallback/recovery, errors, policy decisions. Filter repetitive
framework/DB/HTTP internals unless they establish latency, ownership, or a failure boundary. Don't
duplicate the same prompt/response on every child — put evidence on the owning span and user-facing
I/O on the root.

## Bound and protect content

Prompts, tool results, documents, and payloads can hold credentials, personal/regulated data, source
code, untrusted output, and binaries.

- Redact credentials and personal data **before export** — post-ingestion redaction cannot stop
  data entering the pipeline.
- Truncate/unbounded tool output; keep stable references for full documents; avoid inline binaries.
- Choose payload retention before production; test that retained projections still support enabled Rules.

## Quality levels

| Level       | Evidence                                                         | Result                            |
| ----------- | ---------------------------------------------------------------- | --------------------------------- |
| Visible     | IDs, timestamps, names, parents                                  | Tree and timing                   |
| Searchable  | Service, operation, conversation, user, agent, model, status     | Filters, summaries, conversations |
| Diagnosable | Goal, ordered messages, tool I/O, failures, retries, final state | Rules and Findings                |

Feed diagnosable traces to workflows behind Findings; infrastructure-only telemetry may stay
visible/searchable without private content.

## Common failure patterns

| Pattern                               | Why it fails                                         |
| ------------------------------------- | ---------------------------------------------------- |
| One span per model request only       | Tools, retrieval, orchestration, verification absent |
| One trace for a long-lived chat       | Boundaries, flushing, per-turn causality unclear     |
| New conversation id every turn        | Cross-turn evidence lost                             |
| One identity for all agents           | Ownership and handoffs ambiguous                     |
| Success overwrites failed retry       | Recovery evidence disappears                         |
| Error text without `ERROR` status     | Error filters/signals miss it                        |
| Request-specific span names           | Searches and aggregates fragment                     |
| Full raw payload on every span        | Cost, noise, privacy exposure                        |
| Model path + app both record one call | Duplicate evidence distorts counts                   |

## Review checklist

- [ ] One bounded run/turn per trace; root input states the real goal; root output records the answer or explicit failure.
- [ ] Stable low-cardinality names; model/retrieval/tool/verification in causal order.
- [ ] Every agent span has an explicit participant id; related traces share one conversation id.
- [ ] Tool calls, results, failures, and retries stay distinct; errors set `ERROR` + `error.type`.
- [ ] Sensitive and unbounded content removed before export.
- [ ] Workbench trace and conversation views match the real execution.
- [ ] One known failure supports a Finding without unstated assumptions.

## Limitations

- Quality cannot be recovered after ingestion; redaction/projection must be chosen at source or intake.
- Infrastructure-only telemetry won't meet Rule evidence floors.
- Random in-trace sampling that drops failures or terminal answers breaks causality — sample at the
  conversation/run level.

## Next

<CardGrid columns="3">
  <Card title="Trace model" icon="book-open" href="./trace-model.md" desc="Exact boundaries and attributes."/>
  <Card title="Production tracing" icon="server" href="./production.md" desc="Sampling, batching, retention, privacy."/>
  <Card title="Multi-agent" icon="route" href="./multi-agent.md" desc="Context propagation across participants."/>
</CardGrid>
