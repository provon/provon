---
description: Complete reference of OpenTelemetry and GenAI attributes Provon recognizes — core fields, resource, agent, user, model, messages, tools, retrieval, usage, cost, and evaluation.
updated: 2026-12-19
---

# Tracing Attribute Reference

Provon accepts standard OpenTelemetry spans and projects recognized GenAI attributes into trace,
conversation, user, cost, and diagnostic read models. Unknown OTel attributes remain on the span
when payload retention allows it. For boundary and topology decisions, read
[Trace model and instrumentation](../tracing/trace-model.md).

<CardGrid columns="4">
  <Card title="Core OTel" icon="book-open" href="#core-opentelemetry-fields" desc="Identity, timing, status, events."/>
  <Card title="Resource" icon="server" href="#resource-attributes" desc="Service and environment identity."/>
  <Card title="Agent & workflow" icon="route" href="#execution-and-grouping" desc="Operation, conversation, agent."/>
  <Card title="Users" icon="radar" href="#user-attributes" desc="Observed application users."/>
  <Card title="Model I/O" icon="cpu" href="#model-request-and-response" desc="Request, response, server."/>
  <Card title="Messages & tools" icon="wrench" href="#messages-and-instructions" desc="Structured content."/>
  <Card title="Usage & cost" icon="sparkles" href="#usage-and-cost" desc="Tokens and price keys."/>
  <Card title="Evaluation" icon="stethoscope" href="#evaluation-events" desc="gen_ai.evaluation.result."/>
</CardGrid>

```mermaid
flowchart LR
  A["OTLP span / log / metric"] --> B["Schema normalization"]
  B --> C["GenAI + user + cost projection"]
  C --> D["Trace summaries & read models"]
  C --> E["Findings & diagnostics"]
  C --> F["Cost attribution"]
```

## Core OpenTelemetry fields

| OTLP field          | Purpose                                                              |
| ------------------- | -------------------------------------------------------------------- |
| `traceId`           | Groups spans into one bounded execution                              |
| `spanId`            | Identifies one operation                                             |
| `parentSpanId`      | Connects a child to a parent inside the same trace                   |
| `name`              | Stable, low-cardinality operation name                               |
| `kind`              | `INTERNAL` · `SERVER` · `CLIENT` · `PRODUCER` · `CONSUMER`           |
| start/end time      | Orders work and calculates duration; normalized to Unix milliseconds |
| `status`            | `UNSET` · `OK` · `ERROR`                                             |
| `attributes`        | Operation evidence and searchable dimensions                         |
| resource attributes | Workload identity: service, version, environment                     |
| `events`            | Point-in-time facts such as recorded exceptions                      |

Preserve stable trace and span IDs across exporter retries.

## Resource attributes

Set these once on the OTel resource:

| Attribute                     | Requirement | Use                                       |
| ----------------------------- | ----------- | ----------------------------------------- |
| `service.name`                | Recommended | Stable workload or agent-service identity |
| `service.version`             | Optional    | Deployed application version              |
| `deployment.environment.name` | Recommended | `production` · `staging` · `development`  |

Provon also recognizes `deployment.environment` and `environment` on resource or span attributes
when projecting environment views. Prefer `deployment.environment.name` for new instrumentation.

## Execution and grouping

| Attribute                  | Type   | Use                                                            |
| -------------------------- | ------ | -------------------------------------------------------------- |
| `gen_ai.operation.name`    | string | Classifies inference, tool, retrieval, agent, or workflow work |
| `gen_ai.conversation.id`   | string | Groups related traces across turns or independent runs         |
| `gen_ai.agent.id`          | string | Stable participant identity                                    |
| `gen_ai.agent.name`        | string | Human-readable participant name                                |
| `gen_ai.agent.version`     | string | Participant behavior or release version                        |
| `gen_ai.agent.description` | string | Optional participant description                               |
| `gen_ai.workflow.name`     | string | Stable workflow or orchestration name                          |

### Operation mapping

| `gen_ai.operation.name` | Projected span type |
| ----------------------- | ------------------- |
| `embeddings`            | `embeddings`        |
| `retrieval`             | `retrieval`         |
| `execute_tool`          | `execute_tool`      |
| `create_agent`          | `create_agent`      |
| `invoke_agent`          | `invoke_agent`      |
| `invoke_workflow`       | `invoke_workflow`   |
| Other values            | `inference`         |

Use current OpenTelemetry GenAI operation names; do not encode operation type only in the span name.

### Conversation aliases

New instrumentation should use `gen_ai.conversation.id`. The normalizer checks, in order:

```text
gen_ai.conversation.id → conversation.id → conversation_id
→ provon.conversation_id → thread.id → thread_id
```

If none is present, CLI diagnosis falls back to the trace ID as the trajectory boundary: the trace
stays diagnosable alone, but cross-trace conversation evidence cannot be reconstructed.

## User attributes

| Attribute        | Type     | Use                                       |
| ---------------- | -------- | ----------------------------------------- |
| `user.id`        | string   | Opaque observed application-user ID       |
| `user.hash`      | string   | Stable privacy-preserving user identity   |
| `user.name`      | string   | Optional display name                     |
| `user.full_name` | string   | Optional full name                        |
| `user.email`     | string   | Optional email, subject to privacy policy |
| `user.roles`     | string[] | Optional application roles                |

These describe users observed in agent activity, not Provon workspace members. Prefer opaque IDs and
send personal data only when the deployment is allowed to retain it.

## Model request and response

| Attribute                             | Type     | Purpose                                       |
| ------------------------------------- | -------- | --------------------------------------------- |
| `gen_ai.provider.name`                | string   | Provider identity for filters and cost lookup |
| `gen_ai.request.model`                | string   | Requested model ID                            |
| `gen_ai.request.choice.count`         | integer  | Number of choices requested                   |
| `gen_ai.request.seed`                 | integer  | Sampling seed                                 |
| `gen_ai.request.stream`               | boolean  | Streaming request flag                        |
| `gen_ai.request.frequency_penalty`    | number   | Frequency penalty                             |
| `gen_ai.request.max_tokens`           | integer  | Maximum generated tokens                      |
| `gen_ai.request.presence_penalty`     | number   | Presence penalty                              |
| `gen_ai.request.stop_sequences`       | string[] | Stop sequences                                |
| `gen_ai.request.temperature`          | number   | Sampling temperature                          |
| `gen_ai.request.top_k`                | number   | Top-k sampling                                |
| `gen_ai.request.top_p`                | number   | Nucleus sampling                              |
| `gen_ai.request.encoding_formats`     | string[] | Embedding encoding formats                    |
| `gen_ai.response.id`                  | string   | Provider response ID                          |
| `gen_ai.response.model`               | string   | Actual response model                         |
| `gen_ai.response.finish_reasons`      | string[] | Finish reasons                                |
| `gen_ai.response.time_to_first_chunk` | number   | TTFT in seconds                               |
| `gen_ai.output.type`                  | string   | Output modality/type                          |
| `server.address`                      | string   | Server host                                   |
| `server.port`                         | integer  | Server port                                   |

Provider and model identity power trace filters and cost lookup. Prefer the actual response model
when a provider returns one.

## Messages and instructions

| Attribute                    | Type            | Use                                |
| ---------------------------- | --------------- | ---------------------------------- |
| `gen_ai.input.messages`      | structured JSON | Input messages for the operation   |
| `gen_ai.output.messages`     | structured JSON | Output messages from the operation |
| `gen_ai.system_instructions` | structured JSON | System or developer instructions   |
| `gen_ai.tool.definitions`    | structured JSON | Tools made available to the model  |

Use role-labeled message objects where possible:

```json
[{ "role": "user", "content": "Verify the deployment and report the result." }]
```

The root agent span should expose the bounded run's user goal and terminal output; child inference
spans should contain the messages they actually consumed and produced.

## Tool attributes

| Attribute                    | Type            |
| ---------------------------- | --------------- |
| `gen_ai.tool.name`           | string          |
| `gen_ai.tool.type`           | string          |
| `gen_ai.tool.description`    | string          |
| `gen_ai.tool.call.id`        | string          |
| `gen_ai.tool.call.arguments` | structured JSON |
| `gen_ai.tool.call.result`    | structured JSON |

Use one `execute_tool` span per attempt. Keep failed attempts and their results, set span status
`ERROR`, and add `error.type`. Do not replace a failed attempt with a later successful result.

## Retrieval and embeddings

| Attribute                           | Type            |
| ----------------------------------- | --------------- |
| `gen_ai.data_source.id`             | string          |
| `gen_ai.retrieval.query.text`       | string          |
| `gen_ai.retrieval.documents`        | structured JSON |
| `gen_ai.embeddings.dimension.count` | integer         |

Bound retrieved documents before export. A stable document reference and the decisive excerpt are
usually more useful than copying an entire corpus into one span.

## Usage and cost

| Attribute                                  | Type    |
| ------------------------------------------ | ------- |
| `gen_ai.usage.input_tokens`                | integer |
| `gen_ai.usage.output_tokens`               | integer |
| `gen_ai.usage.reasoning.output_tokens`     | integer |
| `gen_ai.usage.cache_creation.input_tokens` | integer |
| `gen_ai.usage.cache_read.input_tokens`     | integer |

Provon derives cost from provider, model, and usage when the model matches its pricing catalog (see
[Model Pricing API](./model-pricing.md)). Applications can supply explicit USD cost with these
attributes; provided cost takes precedence over catalog calculation.

| Bucket           | Primary attribute                        | Accepted aliases                                    |
| ---------------- | ---------------------------------------- | --------------------------------------------------- |
| Input            | `gen_ai.usage.cost.input`                | `gen_ai.cost.input`                                 |
| Output           | `gen_ai.usage.cost.output`               | `gen_ai.cost.output`                                |
| Reasoning output | `gen_ai.usage.cost.reasoning_output`     | `gen_ai.cost.reasoning_output`                      |
| Cache creation   | `gen_ai.usage.cost.cache_creation_input` | `gen_ai.cost.cache_creation_input`                  |
| Cache read       | `gen_ai.usage.cost.cache_read_input`     | `gen_ai.cost.cache_read_input`                      |
| Total            | `gen_ai.usage.cost.total`                | `gen_ai.cost.total` · `llm.usage.cost` · `cost_usd` |

All values are USD numbers. If only the total is supplied it is used directly; otherwise the total
is the sum of any supplied buckets.

## Evaluation events

The log event `gen_ai.evaluation.result` carries structured evaluation attributes:

| Attribute                       | Type   | Use                       |
| ------------------------------- | ------ | ------------------------- |
| `gen_ai.evaluation.name`        | string | Evaluation name           |
| `gen_ai.evaluation.score.label` | string | Score label               |
| `gen_ai.evaluation.score.value` | number | Numeric score             |
| `gen_ai.evaluation.explanation` | string | Evaluator explanation     |
| `gen_ai.response.id`            | string | Evaluated response ID     |
| `error.type`                    | string | Evaluation error category |

GenAI metrics additionally project `gen_ai.token.type` alongside operation, provider, model, and
server attributes.

## Errors

For a failed operation:

1. Set span status to `ERROR`.
2. Set `error.type` to a stable category.
3. Record the exception event when the SDK supports it.
4. Keep the failed provider or tool result.
5. Represent recovery as a later span.

Error text without error status can remain visible but may be missed by error filters and
deterministic diagnostic signals.

## Structured values

OTLP attributes carry primitives, arrays, and key-value lists. Provon preserves bounded JSON-friendly
structures for messages, tools, definitions, and retrieval documents. When an SDK cannot emit a
structured attribute, JSON-encode it:

```ts
span.setAttribute(
  'gen_ai.tool.call.result',
  JSON.stringify({ status: 'failed', reason: 'permission_denied' }),
);
```

Valid JSON-looking strings for recognized structured fields are parsed; invalid JSON remains a
string and loses the structured projection.

## Minimum evidence sets

| Goal        | Minimum fields                                                                    |
| ----------- | --------------------------------------------------------------------------------- |
| Visible     | Core IDs, timestamps, names, and parent relationships                             |
| Searchable  | `service.name`, operation, conversation, user, agent, model, environment, status  |
| Diagnosable | Goal, ordered messages, tool inputs/results, errors, retries, and terminal output |

Do not emit derived conclusions such as `hallucinated=true` as execution facts. Provon derives
diagnostic labels from objective evidence and publishes them as Findings.

## Related

- [Trace Read API](./traces.md) · [Telemetry Read API](./telemetry.md) · [OTLP ingest](./otlp.md)
- [Model Pricing API](./model-pricing.md) · [Findings API](./findings.md)
- [Trace model](../tracing/trace-model.md) · [Findings overview](../findings/index.md)
