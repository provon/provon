---
description: The vocabulary of Provon — organization, project, task, trace, conversation, rule, decision, guide, and memory — and how they relate.
updated: 2026-12-31
---

# Core concepts

Provon turns evidence from real agent runs into decisions and reviewable artifacts. This page is
the vocabulary; each concept links to its detailed guide.

## The object model

```mermaid
flowchart LR
  O["Organization"] --> K["API keys"]
  O --> R["Rules<br/>guardrails · guides · memory"]
  O --> M["Memory library<br/>org / project visibility"]
  O --> P["Project"]
  P --> TK["Task"] --> C["Conversation"]
  P --> CN["Connectors · source folders"]
  C --> T1["Trace"]
  C --> T2["Trace"]
  T1 --> S["Spans: model · tool · guard decision"]
  T2 --> S
  S --> M
  R -->|"guides as context / skill"| A["User's agent applies the rules that fit its task"]
  M -->|"injected into"| C
```

An organization owns shared configuration — API keys, Rules (Enforce/Guide/Learn), Models, and the
memory library — and every project in it uses that configuration. A project scopes data and
evidence: tasks, traces, connectors, and source folders. There is no project inheritance layer. A
**task** is a unit of dispatched agent work whose runs can each carry a conversation. A
**conversation** groups many **traces** through a stable conversation id; a trace holds causally
ordered **spans** for model calls, tool calls, and guard decisions.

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
action it produces. The same rule kernel backs three families, named for the guarantee the platform
provides and all managed in **Organization Settings → Rules**:

| Family      | Backed by               | Timing                                   | Produces                      | Guide                                |
| ----------- | ----------------------- | ---------------------------------------- | ----------------------------- | ------------------------------------ |
| **Enforce** | Guardrails              | Synchronous, before the action           | allow / deny / ask / redact   | [Guardrails](../guardrails/index.md) |
| **Guide**   | Guides                  | Delivered to the agent as context/skill  | Agent applies relevant guides | [Guides](../guides/index.md)         |
| **Learn**   | Memory extraction rules | Asynchronous, after conversations settle | Durable memory records        | [Memory rules](../memory/rules.md)   |

## Task

A **Task** is a unit of work dispatched to a connected coding agent, followed from assignment through
review. It keeps the request, runs, questions, and result together; each run can show its agent
session's trajectory and spans. See [Tasks](../tasks/index.md).

## Trace

A **Trace** is one causally connected execution — model calls, tool calls, retrieval, handoffs,
latency, tokens, cost, and errors. Stable conversation identity lets Provon judge multi-turn
outcomes rather than isolated requests. Open traces from a task run, a Dashboard widget, or a
guardrail rule's hits in the Sessions drawer. See the [trace model](../tracing/trace-model.md).

## Guide

A **Guide** is an organization standard rendered into agent context or a skill document — built-in
guides cover file naming, required files, terminology, document headings, and a visual rubric, and
organizations can add custom guides. The agent decides which delivered guides fit its current task
and checks its own work; Provon does not evaluate the work or collect results. See
[Guides](../guides/index.md).

## Learn rule (Memory)

A **Memory** is a durable fact extracted from settled conversations — or added by a teammate — such
as a convention, preference, architecture decision, environment fact, or workflow. Every memory
belongs to the organization with `org` visibility (available in every project) or `project`
visibility (consumed only in its origin project), and the organization memory library lists every
record. Memories are **derived data, not instructions**, never feed the synchronous guard decision,
and can be edited, archived, or deleted in **Organization Settings → Memories**. They reach later
sessions as one bounded session-start context block through the DSH plugin or session-start hook
injection when the session has a project. See [Memory](../memory/index.md).

## Evidence and provenance

Traces explain how work unfolded and keep guard decisions as evidence. Every memory keeps a path
back to the spans that motivated it. This is what makes the improvement loop auditable instead of
treating model output as truth.

## Check your understanding

<CardGrid columns="2">
  <Card title="Run the loop" icon="rocket" href="./quickstart.md" desc="Connect, block a call, and inspect the trace."/>
  <Card title="Read the trace model" icon="route" href="../tracing/trace-model.md" desc="Identity, spans, and causality in depth."/>
</CardGrid>
