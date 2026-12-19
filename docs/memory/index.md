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
  M --> CTX["Context endpoint"]
  CTX --> H["Hooks / DSH injection"]
  M --> MCP["MCP search_memories"]
  H --> N["Next session"]
  MCP --> N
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
| `status`            | `active` · `superseded` · `expired`                    |
| `expiresAt`         | Optional TTL; empty means kept until forgotten         |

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

Each built-in [memory rule](./rules.md) owns a subset of these kinds; the extractor cannot emit a
kind outside the allowed set.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> active: extracted + cited
  active --> active: same fingerprint re-observed (merge)
  active --> superseded: manually marked replaced
  active --> expired: TTL elapses
  superseded --> active: same fact re-observed
  expired --> active: same fact re-observed
  active --> [*]: forgotten (deleted)
  superseded --> [*]
  expired --> [*]
```

A `(project, fingerprint)` is the unique natural key of a statement, so repeated extraction of the
same fact merges into the same row (content, confidence, and citations are updated) and is safe to
replay. If the row was expired or manually marked superseded, re-observing the fact reactivates it.
Editing a statement recomputes its fingerprint; only `active`, unexpired memories are returned by
context and search. TTL expiry is applied both by the maintenance sweep and inline at read time.

## Where memories come from and go

<CardGrid columns="3">
  <Card title="Configure extraction" icon="shield-check" href="./rules.md" desc="Five built-in rules under Rules → Memory; tune kinds, focus, threshold, TTL."/>
  <Card title="Review and edit" icon="book-open" href="../api/memories.md" desc="Memory library in Workbench; list, edit, and delete via the REST API."/>
  <Card title="Inject into agents" icon="terminal" href="./injection.md" desc="Automatic hook/DSH context or on-demand MCP search."/>
</CardGrid>

Extraction runs asynchronously after trace summaries settle, alongside diagnosis and guardrail
findings. It needs a model configured in **Settings → Models**; projects without a usable
extraction model simply produce no memories.

> [!WARNING]
> Memory is project-scoped in the current version — there is no per-user or per-organization memory
> axis. Treat extracted content as potentially sensitive: review it in the Memory library and use
> TTLs for transient environment facts.

## Next steps

1. Enable and tune [memory rules](./rules.md).
2. Choose how agents receive context in [injection](./injection.md).
3. Automate review with the [Memory API](../api/memories.md).
