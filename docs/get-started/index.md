---
description: What Provon is, how the guard–trace–memory loop works, and where it enforces versus observes.
updated: 2026-12-31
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
    M["Memories: durable shared context"]
  end
  learn --> H["3 · Improve"]
  H -->|"new rules"| D
  H -->|"next session context"| A
```

## Three families, one rule system

<CardGrid columns="3">
  <Card title="Enforce" icon="shield-check" href="../guardrails/index.md" desc="Synchronous guardrails: allow / deny / ask on tool calls and model requests. Deterministic rules need no model key."/>
  <Card title="Guide" icon="stethoscope" href="../guides/index.md" desc="Deliver organization guides to agents as context or skills so they apply the standards that fit their task."/>
  <Card title="Learn" icon="database" href="../memory/index.md" desc="Extract durable conventions, decisions, and preferences, then inject them into later sessions."/>
</CardGrid>

All three are configured on the same **Organization Settings → Rules** surface and stored as one
organization rule document with three owners: `enforce`, `guide`, and `learn`.

## Where Provon sits

| Your boundary                                                  | Integration                                  | Blocks in real time?      |
| -------------------------------------------------------------- | -------------------------------------------- | ------------------------- |
| Local coding agents — Claude Code, Codex, Cursor, OpenCode, Pi | [Agent hooks](../connect/agent-hooks.md)     | Yes, `PreToolUse`         |
| Your own app or runtime                                        | [SDK](../connect/sdks.md)                    | Yes — in your runtime     |
| DeepSeek Harness                                               | [DSH plugin](../connect/dsh.md)              | Yes, in process           |
| Existing instrumentation                                       | [OpenTelemetry](../tracing/opentelemetry.md) | No — evidence only        |
| Agent investigation                                            | [MCP server](../connect/mcp-server.md)       | No — read-only by default |

## The loop in six steps

<Steps>
  <Step title="Connect one path">
    Install hooks, use an SDK, or add the DSH plugin. Authenticate with an organization or
    project-scoped API key.
  </Step>
  <Step title="Add one rule">
    Enable a deterministic term-block rule in **Organization Settings → Rules → Enforce** — no model provider key needed.
  </Step>
  <Step title="Enforce and capture">
    A matching call is denied before it runs; every decision is recorded as a trace span.
  </Step>
  <Step title="Guide and learn">
    Enabled guides are injected into agent sessions; the agent decides which guides fit its task
    and checks its own work. Settled conversations also yield durable memories.
  </Step>
  <Step title="Review and tune">
    Edit memories in **Organization Settings → Memories** and tune guides in
    **Organization Settings → Rules → Guide**.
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

Provon does **not** edit your repository or apply patches. Every memory carries a citation back to
the evidence that produced it, and your team owns the change.

## Next

<CardGrid columns="3">
  <Card title="Quickstart" icon="rocket" href="./quickstart.md" desc="A working guard loop in about 10 minutes."/>
  <Card title="Core concepts" icon="book-open" href="./core-concepts.md" desc="Projects, traces, rules, checks, memories."/>
  <Card title="Connect your agent" icon="plug" href="../connect/index.md" desc="Compare every integration path."/>
</CardGrid>
