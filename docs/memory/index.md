---
description: How Provon remembers durable project facts from settled conversations — extraction, citations, team curation, and session-start injection.
updated: 2026-12-27
---

# Memory

Memory is Provon's **team-native durable context layer**. Every project has one shared memory
library: after a conversation settles, rule-driven extraction turns verified statements into
project-scoped memories — conventions, decisions, preferences, environment facts, and workflows —
that teammates and their agents all read. An offline **memory reconciliation** pass aligns that
library with newer conversation evidence. People can also add, edit, pin, archive, and delete
memories directly in the Memory library or through the API.

```mermaid
flowchart LR
  T["Settled conversations"] --> R["Memory rule"]
  R --> X["Extractor model"]
  X --> C{"Citation + confidence gate"}
  C -->|"passes"| M["Shared project memory"]
  C -->|"rejected"| T
  P["Teammates · Workbench / API"] --> M
  M --> UI["Memory library review"]
  M --> EP["GET /memories/context"]
  EP --> N["Next agent session"]
```

## What a memory is

One memory is a concise, self-contained statement an agent can act on next session, shared with
the whole project, with:

| Field               | Purpose                                           |
| ------------------- | ------------------------------------------------- |
| `kind`              | One of five closed categories (below)             |
| `content` / `title` | The statement and an optional short title         |
| `topics`            | Search tags                                       |
| `citations`         | Where it came from: conversation link and excerpt |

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

The single [memory policy](./rules.md) is driven by your focus points; the extractor classifies
each statement into one of these kinds and cannot emit a kind outside the closed set.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> active: extracted with citation, or added by a teammate
  active --> active: same statement re-observed (citations merged)
  active --> active: edited (fingerprint recomputed)
  active --> archived: archived (kept for review, excluded from context)
  archived --> active: restored, or a teammate adds it again
  active --> [*]: deleted for everyone
  archived --> [*]: deleted for everyone
```

A `(project, fingerprint)` is the unique natural key of a statement, so repeated extraction of the
same fact merges into the same row (citations and tags are merged) and is safe to replay. Editing a
statement recomputes its fingerprint. `archived` memories stay in the library for review but are
excluded from retrieval and context; extraction never revives an archived statement automatically.

## Who writes memory

- **Automatic extraction.** After a conversation settles, one extractor call proposes statements
  that match the project's focus points; each must carry a grounded citation and clear the
  confidence floor. The result is published to the shared library.
- **People.** Team members add, edit, archive, restore, and delete memories in the Workbench or
  through the API. Adding a statement that already exists returns the existing row; adding an
  archived statement restores it.
- **Answers.** When a teammate answers a question an agent asked, the answer is written back as a
  cited memory so the same question does not need a person twice.
- **Reconciliation.** An offline pass reads the active library plus conversations settled in the
  evidence window (default: the last 24 hours, or an explicit `sinceMs`), then the model proposes
  only two ops: `create` a grounded missing or corrected statement, or `archive` an active memory
  as `duplicate` (with `duplicateOf`), `superseded`, or `wrong` (with citation support). Code
  validates the snapshot, pinned protection, grounding, stale revisions and per-run caps before
  anything writes. Corrections are `archive` + `create`; there is no in-place rewrite and no
  delete. Archive is reversible from the Memory library; reconciliation never runs automatically
  unless a caller invokes it. Plan with the API or `provon memory reconcile` first (dry-run by
  default); pass `apply` / `--apply` to write.

Content that looks like a credential is rejected on every write path — extraction and API writes
alike — so secrets are never stored as memory.

## Where memories come from and go

<CardGrid columns="3">
  <Card title="Configure extraction" icon="shield-check" href="./rules.md" desc="One Memory policy under Rules → Memory: focus points plus an optional extraction model."/>
  <Card title="Curate the library" icon="book-open" href="../api/memories.md" desc="Review, add, edit, archive and delete memories in Workbench or via the REST API."/>
  <Card title="Inject into agents" icon="terminal" href="./injection.md" desc="Session-start context from the shared store for DSH and session-start hooks."/>
</CardGrid>

Extraction runs asynchronously after trace summaries settle, alongside check and guardrail
findings. It needs a model configured in **Settings → Models**; projects without a usable
extraction model simply produce no memories.

> [!WARNING]
> Memory is project-scoped: every member of the project sees the same library. Treat extracted
> content as potentially sensitive: review it in the Memory library and delete or archive transient
> facts when they are no longer true.

## Next steps

1. Configure focus points and enable [memory extraction](./rules.md).
2. Choose how agents receive context in [injection](./injection.md).
3. Add or curate memories with the [Memory API](../api/memories.md).
