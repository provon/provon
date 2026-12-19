---
description: What Provon is, how the guard–trace–finding–memory loop works, and where it enforces versus observes.
updated: 2026-12-19
---

# What Provon does

Provon is the **decision layer for AI agents**. It sits between your agent and the actions it
takes, evaluates rules in milliseconds, and turns the resulting evidence into improvements your
team can review.

```mermaid
flowchart TB
  subgraph enforce["1 · Enforce (synchronous)"]
    A["Tool call / model request"] --> D{"Rule decision"}
    D -->|"allow"| R["Runs"]
    D -->|"deny / ask"| S["Stopped"]
  end
  R --> T["Trace evidence"]
  S --> T
  T --> subgraph learn["2 · Learn (asynchronous)"]
    F["Findings: clustered failures"]
    M["Memories: durable project context"]
  end
  learn --> H["3 · Improve"]
  H -->|"new rules"| D
  H -->|"next session context"| A
```

## Three jobs, one rule system

<CardGrid columns="3">
  <Card title="Guard" icon="shield-check" href="../guardrails/index.md" desc="Synchronous allow / deny / ask on tool calls and model requests. Deterministic rules need no model key."/>
  <Card title="Diagnose" icon="stethoscope" href="../findings/index.md" desc="Cluster recurring failures from settled traces into reviewable Findings with cited evidence."/>
  <Card title="Remember" icon="database" href="../memory/index.md" desc="Extract durable conventions, decisions, and preferences, then inject them into later sessions."/>
</CardGrid>

All three are configured on the same **Rules** surface (`/rules`) and stored as one rule document
with three owners: `guardrails`, `diagnosis`, `memory`.

## Where Provon sits

| Your boundary                                                  | Integration                                  | Blocks in real time?      |
| -------------------------------------------------------------- | -------------------------------------------- | ------------------------- |
| Local coding agents — Claude Code, Codex, Cursor, OpenCode, Pi | [Agent hooks](../connect/agent-hooks.md)     | Yes, `PreToolUse`         |
| Your own app or runtime                                        | [Guard API / SDK](../connect/guard-api.md)   | Yes, `POST /v1/guard`     |
| DeepSeek Harness                                               | [DSH plugin](../connect/dsh.md)              | Yes, in process           |
| Existing instrumentation                                       | [OpenTelemetry](../tracing/opentelemetry.md) | No — evidence only        |
| Agent investigation                                            | [MCP server](../connect/mcp-server.md)       | No — read-only by default |

## The loop in six steps

<Steps>
  <Step title="Connect one path">
    Install hooks, call the Guard API, or add the DSH plugin. Authenticate with a project API key.
  </Step>
  <Step title="Add one rule">
    Enable a deterministic term-block rule in **Rules → Guardrails** — no model provider key needed.
  </Step>
  <Step title="Enforce and capture">
    A matching call is denied before it runs; every decision is recorded as a trace span.
  </Step>
  <Step title="Diagnose and remember">
    After a conversation settles, diagnostic rules cluster repeated problems into Findings and
    memory rules extract durable facts.
  </Step>
  <Step title="Repair and review">
    Confirm or dismiss Findings, hand them to GitHub / GitLab / Linear / Jira, and edit memories
    in the Memory library.
  </Step>
  <Step title="Verify on new traces">
    Run the agent again. New evidence shows whether the change worked; rules and context improve
    the next session.
  </Step>
</Steps>

## What Provon does not do

> [!WARNING]
> Guardrails only apply at the boundary you connect. Passing a guard is not proof the agent
> completed the user's goal; application authorization and tool execution remain your
> responsibility. OTLP and transcript uploads observe only — they cannot stop a call.

Provon does **not** edit your repository, apply patches, or treat model-generated diagnosis as
ground truth. Every Finding and memory carries a citation back to the evidence that produced it,
and your team owns the change.

## Next

<CardGrid columns="3">
  <Card title="Quickstart" icon="rocket" href="./quickstart.md" desc="A working guard loop in about 10 minutes."/>
  <Card title="Core concepts" icon="book-open" href="./core-concepts.md" desc="Projects, traces, rules, findings, memories."/>
  <Card title="Connect your agent" icon="plug" href="../connect/index.md" desc="Compare every integration path."/>
</CardGrid>
