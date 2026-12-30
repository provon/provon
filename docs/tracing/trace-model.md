---
description: Trace, conversation, and span boundaries — identity sources, GenAI attributes, tool evidence, and the three evidence-quality levels.
updated: 2026-12-19
---

# Trace model

Structure decides whether Provon only **displays** telemetry or can **reconstruct** a run for
check. Field-level contract: [attribute reference](../api/tracing-attributes.md); workflow and
anti-patterns: [Best practices](./best-practices.md).

## Causality model

```mermaid
flowchart TB
  G["User goal"] --> C["Conversation · stable id"]
  C --> T1["Trace 1 · turn 1"]
  C --> T2["Trace 2 · turn 2"]
  T1 --> R1["Root span · invoke_agent"]
  R1 --> A1["Model · chat"]
  R1 --> A2["Tool · execute_tool"] --> E1["Events/attributes: args, result, error"]
```

Three identifiers answer three questions — keep them separate:

| Identifier                | Answers                            | Scope            |
| ------------------------- | ---------------------------------- | ---------------- |
| Trace id + parent span id | What executed causally in one run? | One trace tree   |
| `gen_ai.conversation.id`  | Which runs serve one goal?         | Across traces    |
| `gen_ai.agent.id`         | Who owned this span?               | Every agent span |

## Boundaries

- **One trace = one bounded unit of work**: an agent run, one user-to-answer request, one turn, or a
  defined workflow. Never keep a trace open for an unbounded chat — new turn, new trace, same
  conversation id.
- **One conversation groups traces in time order.** Preferred `gen_ai.conversation.id`; also
  recognized: `conversation.id`, `conversation_id`, `provon.conversation_id`, `thread.id`,
  `thread_id`. Without it the trace stays visible but falls back to its trace id as trajectory
  boundary; cross-trace evidence is unavailable.
- **One span = one operation, owner, outcome.**

| `gen_ai.operation.name`                             | Span type                   |
| --------------------------------------------------- | --------------------------- |
| `invoke_agent` / `invoke_workflow` / `create_agent` | Agent / workflow / creation |
| `execute_tool`                                      | Tool execution              |
| `retrieval` / `embeddings`                          | Retrieval / embedding       |
| Other (e.g. `chat`)                                 | Inference                   |

Use children for causally nested work; separate traces with one conversation id for independent runs
and later turns.

## Recommended trace tree

```mermaid
flowchart TD
  root["invoke-agent"] --> classify["classify-intent · chat"]
  root --> retrieve["retrieve-context · retrieval"]
  root --> search["search-kb · execute_tool"]
  root --> answer["generate-answer · chat"]
  root --> verify["verify-answer · validation"]
```

The root covers the whole unit; spans appear in execution order beneath it. Set `gen_ai.agent.id` on
every agent-owned span — never identify participants by name.

## Stable names

Names are a query contract: verb-first (`retrieve-context`, `verify-answer`), stable across releases.
Keep request/user/model ids and retry numbers out of names; use attributes (`retry.number=2`).

## Identity provenance

| Capture path            | Trace id                                                          | Conversation grouping                        |
| ----------------------- | ----------------------------------------------------------------- | -------------------------------------------- |
| Model request           | W3C context on the call, or derived                               | `x-otel-gen-ai-conversation-id` header/alias |
| OTLP exporter           | SDK/Collector trace id                                            | `gen_ai.conversation.id` attribute/alias     |
| Transcript sync / hooks | Stable digest of source + session id; span ids digest event parts | Transcript session id                        |

Transcript ids survive re-runs: an updated file updates the same trace. Propagate `traceparent`
across processes for one distributed tree.

## Identity attributes

| Purpose       | Field                                    | Notes                                |
| ------------- | ---------------------------------------- | ------------------------------------ |
| Workload      | Resource `service.name`                  | Stable service name                  |
| Conversation  | `gen_ai.conversation.id`                 | Same on every related trace          |
| Observed user | `user.id`                                | Opaque internal id preferred         |
| Agent         | `gen_ai.agent.id` / `.name` / `.version` | Stable id, display, behavior release |
| Workflow      | `gen_ai.workflow.name`                   | Stable workflow name                 |

Also normalized: `user.email`, `user.full_name`, `user.hash`, `user.name`, `user.roles`. Send only
personal data the deployment may retain.

## GenAI evidence attributes

Unknown attributes are preserved; recognized fields project into read models.

| Evidence  | Attributes                                                                                    |
| --------- | --------------------------------------------------------------------------------------------- |
| Operation | `gen_ai.operation.name`, `gen_ai.provider.name`                                               |
| Model     | `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.response.id`                         |
| Messages  | `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`               |
| Request   | stream, choice count, seed, token limit, temperature, top-k, top-p, penalties, stop sequences |
| Usage     | input, output, reasoning, cache creation, cache read tokens                                   |
| Tool      | name, call id, type, description, arguments, result                                           |
| Retrieval | data source id, query text, retrieved documents                                               |
| Agent     | id, name, version, description                                                                |
| Result    | finish reasons, output type, span status, `error.type`                                        |

Follow current GenAI semantic conventions. If an SDK can't set structured values, JSON-encode them —
Provon parses valid JSON-looking strings for messages, tool data, definitions, documents.

```ts
span.setAttribute(
  'gen_ai.input.messages',
  JSON.stringify([{ role: 'user', content: 'Find the failed deployment.' }]),
);
span.setAttribute(
  'gen_ai.output.messages',
  JSON.stringify([{ role: 'assistant', content: 'The canary health check failed.' }]),
);
```

## Tool, root I/O, and errors

- **Tools:** one `execute_tool` span per attempt with stable `gen_ai.tool.call.id`, name, actual
  arguments, returned result/structured error, `ERROR` + `error.type` on failure. Retries stay
  separate; never overwrite a failed result.
- **Root I/O:** user goal in `gen_ai.input.messages`; terminal answer in `gen_ai.output.messages`.
  Raw transport envelopes go in separate attributes only when allowed.
- **Errors:** `ERROR` status, stable `error.type`, exception event when supported. Recovery is a later
  span. A success-claiming final message after failure is valuable evidence — don't erase the error.

## Check readiness

| Level      | Minimum evidence                                                   | Provon result                    |
| ---------- | ------------------------------------------------------------------ | -------------------------------- |
| Visible    | Trace/span ids, timestamps, names                                  | Tree and timing                  |
| Searchable | Service, operation, conversation, user, model, status              | Lists, filters, summaries        |
| Reviewable | Goal, ordered messages, tool I/O, errors, retries, terminal answer | Trajectory and memory extraction |

Aim for reviewable traces on workflows that depend on memory extraction. Sampling, redaction,
projected-only retention lower the level — document the trade-off first. Agent check results
reference the artifact itself, not the trace.

## Limitations

No conversation id → visible but no cross-trace trajectory. Unknown attributes are preserved but not
projected into Rule evidence. One distributed trace across independent runs is not the default.

## Next

<CardGrid columns="3">
  <Card title="Best practices" icon="flask-conical" href="./best-practices.md" desc="Checklist and anti-patterns."/>
  <Card title="Multi-agent" icon="route" href="./multi-agent.md" desc="Topologies and propagation."/>
  <Card title="Attribute reference" icon="book-marked" href="../api/tracing-attributes.md" desc="Exact fields and aliases."/>
</CardGrid>
