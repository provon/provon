---
description: How Provon remembers durable project facts from settled conversations — extraction, citations, review, and injection into later agent sessions.
updated: 2026-12-19
---

# Memory

Memory is Provon's **durable context layer**. After a conversation settles, rule-driven
extraction turns verified statements into project-scoped memories — conventions, decisions,
preferences, environment facts, and workflows — that later agent sessions can retrieve.

```mermaid
flowchart LR
  T["Settled traces"] --> R["Memory rules"]
  R --> X["Extractor model"]
  X --> C{"Confidence + citation"}
  C -->|"passes"| M["Memory store"]
  C -->|"rejected"| T
  M --> UI["Memory library review"]
  M <-->|"fingerprint sync"| F["MEMORY.md<br/>DSH workspace"]
  F --> CTX["Frozen session snapshot"]
  M --> CTX2["Hook /memories/context"]
  CTX --> N["Next dsh session"]
  CTX2 --> N2["Hook session"]
```

## What a memory is

One memory is a concise, self-contained statement an agent can act on next session, with:

| Field               | Purpose                                                |
| ------------------- | ------------------------------------------------------ |
| `kind`              | One of five closed categories (below)                  |
| `content` / `title` | The statement and an optional short title              |
| `topics`            | Search tags                                            |
| `confidence`        | Extractor confidence; default publish threshold `0.6`  |
| `citations`         | Grounding back to conversation / trace / span excerpts |

Memories are **derived data, never instructions**, and **never feed the synchronous guard
decision**. They only influence what an agent knows in later sessions.

## The five memory kinds

| Kind                    | Remembered examples                                                 |
| ----------------------- | ------------------------------------------------------------------- |
| `project_convention`    | Coding conventions, build/test commands, directory and naming rules |
| `user_preference`       | Language/tone, tooling choices, preferred delivery format           |
| `architecture_decision` | Framework choices, boundaries, accepted trade-offs and rationale    |
| `environment_fact`      | Runtimes/versions, local ports and services, setup steps            |
| `workflow`              | Repeatable release, deploy, and troubleshooting procedures          |

The single [memory policy](./rules.md) is driven by your focus points; the
extractor classifies each statement into one of these kinds and cannot emit a
kind outside the closed set.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> present: extracted + cited
  present --> present: same fingerprint re-observed (merge)
  present --> present: edited (fingerprint recomputed)
  present --> [*]: forgotten (hard delete + tombstone)
```

A `(project, fingerprint)` is the unique natural key of a statement, so repeated extraction of the
same fact merges into the same row (content, confidence, and citations are updated) and is safe to
replay. Editing a statement recomputes its fingerprint. There is no soft "inactive" state: a memory
is either present or forgotten. Forgetting hard-removes the row and writes a fingerprint tombstone, so
the exact wording cannot be revived by later extraction or file sync; reword the statement to keep
a related fact. Every stored memory is returned by context and search.

## Where memories come from and go

<CardGrid columns="3">
  <Card title="Configure extraction" icon="shield-check" href="./rules.md" desc="One Memory policy under Rules → Memory: many focus points plus a cheap screening model."/>
  <Card title="Review and edit" icon="book-open" href="../api/memories.md" desc="Memory library in Workbench; list, edit, and delete via the REST API."/>
  <Card title="Inject into agents" icon="terminal" href="./injection.md" desc="DSH MEMORY.md sync/snapshot or session-start hooks."/>
</CardGrid>

Extraction runs asynchronously after trace summaries settle, alongside diagnosis and guardrail
findings. It needs a model configured in **Settings → Models**; projects without a usable
extraction model simply produce no memories.

> [!WARNING]
> Memory is project-scoped in the current version — there is no per-user or per-organization memory
> axis. Treat extracted content as potentially sensitive: review it in the Memory library and forget
> transient facts when they are no longer true.

## Next steps

1. Configure focus points and enable [memory extraction](./rules.md).
2. Choose how agents receive context in [injection](./injection.md).
3. Automate review with the [Memory API](../api/memories.md).
