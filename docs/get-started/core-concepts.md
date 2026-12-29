---
description: The vocabulary of Provon — project, task, trace, conversation, rule, decision, Finding, and memory — and how they relate.
updated: 2026-12-29
---

# Core concepts

Provon turns evidence from real agent runs into decisions and reviewable artifacts. This page is
the vocabulary; each concept links to its detailed guide.

## The object model

```mermaid
flowchart LR
  P["Project"] --> K["API keys"]
  P --> R["Rules<br/>guardrails · checks · memory"]
  P --> TK["Task"] --> C["Conversation"]
  C --> T1["Trace"]
  C --> T2["Trace"]
  T1 --> S["Spans: model · tool · guard decision"]
  T2 --> S
  S --> E["Evidence"]
  E --> F["Finding"]
  E --> M["Memory"]
  R -->|"evaluated against"| S
  F --> I["Issue tracker work item"]
  M -->|"injected into"| C
```

One project owns its keys, rules, tasks, traces, findings, and memories. A **task** is a unit of
dispatched agent work whose runs can each carry a conversation. A **conversation** groups many
**traces** through a stable conversation id; a trace holds causally ordered **spans** for model
calls, tool calls, and guard decisions.

## Decision

A **decision** is the synchronous answer to one pending action: `allow`, `deny`, or `ask`. It is
produced by the enforcement rules and returned by hooks, the SDK, or the DSH plugin.

- Off / Log records what _would_ happen without stopping anything.
- Block stops the action and returns a bounded reason.
- Redact / Limit transforms or bounds content where the boundary supports it.

See [Agent hooks](../connect/agent-hooks.md), the [SDKs](../connect/sdks.md), and the
[Guardrail Evaluation wire contract](../api/guardrail-evaluation.md).

## Rule

A **Rule** is a typed statement: when it triggers, what it matches, how it is evaluated, and what
action it produces. The same rule kernel backs three families, all managed in **Settings → Rules**:

| Family                         | Timing                                   | Produces                    | Guide                                |
| ------------------------------ | ---------------------------------------- | --------------------------- | ------------------------------------ |
| Guardrails (enforcement point) | Synchronous, before the action           | allow / deny / ask / redact | [Guardrails](../guardrails/index.md) |
| Checks                         | Asynchronous, after traces settle        | Candidates → Findings       | [Checks](../checks/index.md)         |
| Memory                         | Asynchronous, after conversations settle | Durable memory records      | [Memory rules](../memory/rules.md)   |

## Task

A **Task** is a unit of work dispatched to a connected coding agent, followed from assignment through
review. It keeps the request, runs, questions, and result together; each run can show its agent
session's trajectory and spans. See [Tasks](../tasks/index.md).

## Trace

A **Trace** is one causally connected execution — model calls, tool calls, retrieval, handoffs,
latency, tokens, cost, and errors. Stable conversation identity lets Provon judge multi-turn
outcomes rather than isolated requests. Open traces from a task run, a Dashboard widget, a Finding
evidence link, or a guardrail rule's hits in the Sessions drawer. See the
[trace model](../tracing/trace-model.md).

## Finding

A **Finding** is a supported, actionable problem clustered from one or more occurrences. It carries
a cause assessment, severity, confidence, remediation direction, and evidence citations. Findings
are reviewed — confirmed, dismissed, resolved — or handed to an issue tracker. A healthy
conversation may produce none. See [Findings](../findings/index.md).

## Memory

A **Memory** is a durable, project-scoped fact extracted from settled conversations — or added by
a teammate — such as a convention, preference, architecture decision, environment fact, or
workflow. Every member of the project shares the same Memory library. Memories are **derived data,
not instructions**, never feed the synchronous guard decision, and can be edited, archived, or
deleted in **Settings → Memories**. They reach later sessions as one bounded session-start context block
through the DSH plugin or session-start hook injection. See [Memory](../memory/index.md).

## Evidence and provenance

Every Finding and memory keeps a path back to the spans that motivated it. Automated output is a
candidate until thresholds pass and a human reviews it; nothing is published without a grounded
citation. This is what makes the improvement loop auditable instead of treating model output as
truth.

## Check your understanding

<CardGrid columns="2">
  <Card title="Run the loop" icon="rocket" href="./quickstart.md" desc="Connect, block a call, inspect the trace, produce a Finding."/>
  <Card title="Read the trace model" icon="route" href="../tracing/trace-model.md" desc="Identity, spans, and causality in depth."/>
</CardGrid>
