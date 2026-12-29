---
description: What Provon traces record, how conversations group runs, which integration path fits, and what evidence a check needs.
updated: 2026-12-19
---

# Tracing

A trace is the **causal record of one agent run**: goal, model calls, tool spans, retries, errors,
participants, and terminal answer in order. A flat span list shows activity but cannot explain _why_
an action happened.

```mermaid
flowchart LR
  A["Agent activity"] --> T["Traces"] --> S["Summaries"]
  S --> D["Check"] --> F["Findings"]
  S --> M["Memories"]
```

A trace records what happened; a [Finding](../findings/index.md) is a supported conclusion from one or
more traces, and healthy runs with weak evidence produce none. After a conversation settles, the same
pipeline extracts durable [memories](../memory/index.md) for later sessions.

## Pick an entry path

<CardGrid columns="3">
  <Card title="Agent hooks" icon="terminal" href="../connect/agent-hooks.md" desc="Claude Code, Codex, Cursor, OpenCode, Pi. Block before tools plus capture."/>
  <Card title="SDK" icon="plug" href="../connect/sdks.md" desc="TypeScript, Python, and Go. Decisions from your own runtime."/>
  <Card title="OpenTelemetry" icon="route" href="./opentelemetry.md" desc="Standard OTLP/HTTP from SDKs/Collectors. Evidence only."/>
  <Card title="Claude Code native" icon="sparkles" href="./claude-code.md" desc="Use Claude Code's built-in OTel exporter."/>
  <Card title="Codex native" icon="square-terminal" href="./codex.md" desc="Route Codex otel.trace_exporter to Provon."/>
  <Card title="DSH plugin" icon="cpu" href="../connect/dsh.md" desc="In-process decisions, one trace per turn."/>
</CardGrid>

All paths keep their own trace identity and never rewrite another source's ids. First run? Follow the
[Quickstart](../get-started/quickstart.md).

## Hierarchy: conversation → trace → span

```mermaid
flowchart TD
  U["User goal"] --> C["Conversation"]
  C --> T1["Trace A · run/turn"]
  C --> T2["Trace B · next turn"]
  T1 --> R["Root span"] --> S["Model / tool / retrieval"] --> E["Events & attributes"]
```

| Unit              | Built from                                               | Purpose                            |
| ----------------- | -------------------------------------------------------- | ---------------------------------- |
| Conversation      | `gen_ai.conversation.id` or alias; transcript session id | One session/thread; groups traces  |
| Trace             | One request batch or session file/run                    | Ordered unit: root + children      |
| Span              | Request, session root, tool call, step                   | Timing, model, tool, usage, errors |
| Event / attribute | Messages, results, usage, status                         | Evidence payload on a span         |

Open a task run, a Dashboard widget, a Finding evidence link, or a guardrail rule's hits to read
**Trajectory** and **Tree** in the Sessions drawer. See [Explore traces](./explore.md).

## Evidence prerequisites

An empty view means records are missing, not that the system is healthy.

| Prerequisite                         | Enables                                                                | Check                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Key with `telemetry:ingest`          | OTLP/CLI uploads (`401`/`403` without)                                 | **Settings → API keys**; [`provon auth token set`](../cli/authentication.md) |
| Key with `guard:invoke`              | Hook/Guard decisions (`403` without)                                   | [Agent hooks](../connect/agent-hooks.md)                                     |
| Reachable intake target              | Exporter points at Provon, not a debugger/third-party Collector        | [OpenTelemetry](./opentelemetry.md)                                          |
| Real boundary for guard facts        | Model review or real `PreToolUse`/guard decision                       | [SDKs](../connect/sdks.md) · [hooks](../connect/agent-hooks.md)              |
| Conversation identity                | Shared Conversation via `x-otel-gen-ai-conversation-id` or alias       | [Trace model](./trace-model.md)                                              |
| Enabled rules + settled conversation | Automatic Findings need a rule and the idle delay (default 10 minutes) | [Checks](../checks/index.md)                                                 |

> [!NOTE]
> Guardrail facts come from real model-call reviews or real tool-call decisions. A local transcript,
> mock response, or closed issue does not prove a guard fired or a fix worked.

## Capture semantics

| Question     | Answer                                                                        |
| ------------ | ----------------------------------------------------------------------------- |
| `200` means? | Decoded, authorized, staged, queued — not yet rendered; read after processing |
| Signals?     | Traces; logs/metrics where enabled; others get `501`                          |
| Size limit   | Default decoded OTLP limit **10 MiB**; oversized → `413`                      |
| Duplicates?  | Stable transcript-derived ids make re-uploads idempotent                      |
| Secrets?     | CLI redacts sensitive key names and known secret patterns before upload       |
| Stays local? | Transcript files and hook cursor state in the CLI state directory             |

## From evidence to Finding

<Steps>
  <Step title="Evidence exists">
    A trace appears in the task run trace or Dashboard Sessions list.
  </Step>
  <Step title="Context is sufficient">
    Model, tools, timings, grouping visible; metadata-only traces miss Rule floors.
  </Step>
  <Step title="Rules enabled">
    **Findings → Configure rules** (opens **Settings → Rules → Checks**); disabled Rules publish nothing.
  </Step>
  <Step title="Idle window passes">
    Checks run after inactivity (default 10 minutes); `provon traces summarize` does not run them.
  </Step>
  <Step title="Review and verify">
    A Finding is a review judgment. Closing without verification leaves it `awaiting_verification`; a
    recurrence flips it back to `regressed` — [repair semantics](../findings/repair-handoff.md).
  </Step>
</Steps>

## Troubleshooting

| Symptom                        | Fix                                                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| No traces after upload         | Key capability, endpoint `/v1/traces`, flush, time range — [checklist](../get-started/troubleshooting.md#otlp-succeeds-but-no-trace-appears) |
| `401` / `403`                  | Project key with `telemetry:ingest`; provider keys invalid                                                                                   |
| Trace but no Finding           | Enable a check rule, wait for idle, check thresholds/review model                                                                            |
| Turns split into conversations | One stable `gen_ai.conversation.id` — [trace model](./trace-model.md)                                                                        |

## Guides by task

| Task                    | Guide                                                 |
| ----------------------- | ----------------------------------------------------- |
| Spans, ids, causality   | [Trace model](./trace-model.md)                       |
| Workbench / CLI reading | [Explore traces](./explore.md)                        |
| Check-ready setup       | [Best practices](./best-practices.md)                 |
| Multiple agents         | [Multi-agent](./multi-agent.md)                       |
| Real-traffic operations | [Production](./production.md)                         |
| Intake boundaries       | [Telemetry architecture](./telemetry-architecture.md) |
| SDKs / Collectors       | [OpenTelemetry](./opentelemetry.md)                   |
| Native agent telemetry  | [Claude Code](./claude-code.md) · [Codex](./codex.md) |

## Next

<CardGrid columns="3">
  <Card title="Send your first trace" icon="rocket" href="../get-started/quickstart.md" desc="Connect one path and see evidence land."/>
  <Card title="Trace model" icon="book-open" href="./trace-model.md" desc="Boundaries, identity, attributes."/>
  <Card title="Explore traces" icon="radar" href="./explore.md" desc="Sessions drawer, search, CLI read-back."/>
</CardGrid>
