---
description: How Provon remembers durable organization and project facts from settled conversations — extraction, citations, visibility, team curation, and session-start injection.
updated: 2026-12-31
---

# Memory

Memory is Provon's **team-native durable context layer**. Every memory belongs to an
**organization** and carries a visibility: **`org`** memories are shared with every project in the
organization, while **`project`** memories are consumed only in their origin project. After a
conversation settles, rule-driven extraction turns verified statements into memories that teammates
and their agents all read. An offline **memory reconciliation** pass aligns the library with newer
conversation evidence. People can also add, edit, pin, archive, and delete memories directly in
**Organization Settings → Memories** (`/settings/organizations/:slug/memories`) or through the API.

```mermaid
flowchart LR
  T["Settled conversations"] --> R["Memory rule"]
  R --> X["Extractor model"]
  X --> C{"Citation + confidence gate"}
  C -->|"passes"| M["Organization memory<br/>(org or project visibility)"]
  C -->|"rejected"| T
  P["Teammates · Workbench / API"] --> M
  M --> UI["Memory library review"]
  M --> EP["GET /memories/context"]
  EP --> N["Next agent session"]
```

## What a memory is

One memory is a concise, self-contained statement an agent can act on next session, with:

| Field        | Purpose                                                                           |
| ------------ | --------------------------------------------------------------------------------- |
| `content`    | The self-contained statement                                                      |
| `topics`     | Search tags                                                                       |
| `citations`  | Where it came from: conversation link and excerpt                                 |
| `visibility` | `org` — available in every project · `project` — consumed only in its own project |

Memories are **derived data, never instructions**, and **never feed the synchronous guard
decision**. They only influence what an agent knows in later sessions. The admin library lists
every memory in the organization; project and agent context apply visibility at consumption time.

The single [memory policy](./rules.md) is driven by your focus points; each extracted memory is
one self-contained statement plus optional search topics.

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

A `(visibility scope, fingerprint)` is the unique natural key of a statement — the scope is `org`
or one project — so repeated extraction of the same fact in the same scope merges into the same row
(citations and tags are merged) and is safe to replay. Editing a statement or moving it between
scopes recomputes its fingerprint. `archived` memories stay in the library for review but are
excluded from retrieval and context; extraction never revives an archived statement automatically.

## Who writes memory

- **Automatic extraction.** After a conversation settles, one extractor call proposes statements
  that match the organization's focus points; each must carry a grounded citation and clear the
  confidence floor. Extracted memories default to `project` visibility with the owning project.
- **People.** Team members add, edit, archive, restore, and delete memories in the Workbench or
  through the API. Manual organization creation defaults to `org` visibility; project routes default
  to `project` visibility. Adding a statement that already exists in the same visibility scope
  returns the existing row; adding an archived statement restores it.
- **Answers.** When a teammate answers a question an agent asked, the answer is written back as a
  cited memory so the same question does not need a person twice.
- **Reconciliation.** An offline pass reads the active library plus conversations settled in the
  evidence window (default: the last 24 hours, or an explicit `sinceMs`), then the model proposes
  only two ops: `create` a grounded missing or corrected statement (project visibility in the
  reconciled project), or `archive` an active memory as `duplicate` (with `duplicateOf`),
  `superseded`, or `wrong` (with citation support). Code validates the snapshot, pinned protection,
  grounding, stale revisions and per-run caps before anything writes. Corrections are `archive` +
  `create`; there is no in-place rewrite and no delete. Archive is reversible from
  **Organization Settings → Memories**; reconciliation never runs automatically unless a caller
  invokes it. Plan with the API or `provon memory reconcile` first (dry-run by default); pass
  `apply` / `--apply` to write.

Content that looks like a credential is rejected on every write path — extraction and API writes
alike — so secrets are never stored as memory.

## Where memories come from and go

<CardGrid columns="3">
  <Card title="Configure extraction" icon="shield-check" href="./rules.md" desc="One organization Learn rule under Organization Settings → Rules → Learn: focus points plus an optional extraction model."/>
  <Card title="Curate the library" icon="book-open" href="../api/memories.md" desc="Review, add, edit, archive and delete memories in Workbench or via the REST API."/>
  <Card title="Inject into agents" icon="terminal" href="./injection.md" desc="Session-start context from the shared store for DSH and session-start hooks."/>
</CardGrid>

Extraction runs asynchronously after trace summaries settle. It needs a model configured in
**Organization Settings → Models**; organizations without a usable extraction model simply produce
no memories.

> [!WARNING]
> Memory belongs to the organization: `org`-visible memories reach every project in it, and
> `project`-visible memories stay in their origin project. Treat extracted content as potentially
> sensitive: review it in **Organization Settings → Memories** and delete or archive transient facts
> when they are no longer true.

## Next steps

1. Configure focus points and enable [memory extraction](./rules.md).
2. Choose how agents receive context in [injection](./injection.md).
3. Add or curate memories with the [Memory API](../api/memories.md).
