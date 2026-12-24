---
description: Deliver project memories to agents through the file-first MEMORY.md loop in the DSH plugin (with automatic DB sync) and coding-agent session hooks.
updated: 2026-12-19
---

# Inject memories into agents

The durable, editable source of truth for a workspace is `MEMORY.md`. The DSH plugin reconciles it
with the project database and injects two layers: a stable frozen **baseline** at session start and a
query-ranked **recall** block on every turn. Claude Code/Cursor hooks inject the database projection
at session start (baseline) and can fetch per-turn recall from the same endpoint.

```mermaid
flowchart LR
  F["MEMORY.md<br/>(file-first)"] <-->|"fingerprint sync"| M["Project memory store"]
  M --> EP["GET /memories/context<br/>layer=baseline|recall"]
  EP --> H["Session-start hook<br/>Claude Code · Cursor"]
  F --> D0["DSH baseline<br/>frozen first pre-step"]
  F --> D1["DSH recall<br/>ranked per turn"]
  H --> A["Agent sees context"]
  D0 --> A
  D1 --> A
```

## Two injection layers

Injection is budgeted context selection, and there are two physically different selections:

- **Baseline (stable core).** Memories that apply to every turn — curated file order for DSH,
  confidence order for the server — rendered inside a 6,000-character budget and frozen for the
  session. In DSH it is registered at context order `300` so it stays in the stable system-prompt
  prefix and preserves prefix caching.
- **Recall (per-turn).** A lean 2,400-character block ranked against the current user message over
  the full synchronized entry set. DSH ranks locally with the shared lexical scorer (no extra
  network call); hooks call `GET /memories/context?layer=recall&q=…`. Recall is registered just
  after the baseline (order `301`) so its per-turn variation only invalidates the prompt suffix.

Both layers render through one contract (`@provon/memory` `planMemoryInjection`): the same header,
humanized kind labels, line shape, budgets and omission note. The baseline fingerprints are excluded
from recall so a memory is never shown twice; when the whole set fits the baseline, recall is empty
because the model already has every memory. Recall needs a query — a query-less turn contributes no
recall block. The scorer is deterministic and dependency-free (IDF-weighted token overlap with
title/topics weighting, coverage and phrase bonus; Latin words plus Han unigrams/bigrams). Semantic
embedding retrieval is not part of this path.

## Choose a mode

Install-time `--memory-mode` controls the path. Both `provon hook install` and
`provon plugin install dsh` default to `inject`.

| Mode               | Automatic injection | Retrieval path                                                                                                                            |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `inject` (default) | Yes                 | DSH: frozen `MEMORY.md` baseline + per-turn local recall + file↔DB sync. Claude/Cursor hooks: session-start baseline + per-prompt recall. |
| `off`              | No                  | No memory context is configured.                                                                                                          |

The memory mode is exactly `off` or `inject` (default `inject`); there is no separate MCP memory
mode. The on-demand MCP `search_memories` tool is not part of the product — memory reaches agents
through the file/context loop described here.

## File ↔ database synchronization (DSH)

At the first `agent/pre-step` of a session the DSH plugin reconciles `MEMORY.md` with the project
store using the shared `(kind, content)` fingerprint:

- **DB → file:** active database memories missing from the file are appended under their category
  with a `provon:<id>` provenance anchor (including server-extracted memories).
- **File → DB:** file statements missing from the store are validated against the same 8–1000
  character contract and pushed in batches of 200 through
  `POST /v1/projects/:id/memories/sync`. A malformed hand-written bullet is skipped and reported
  instead of failing the whole batch. The default project key includes `memory:write`; a read-only
  key keeps pull-only sync and reports the limitation in `/provon status`, and an invalid key
  (HTTP 401) is reported separately from a missing write scope (HTTP 403).
- **Deletions (local):** a line removed from `MEMORY.md` is tombstoned on that machine so the
  database row is not pulled back. Local deletion never deletes shared database rows.
- **Deletions (global):** `/provon forget <n> --global` calls `DELETE /v1/projects/:id/memories/:id`,
  which records a project-level deletion tombstone keyed by `(project, fingerprint)` and removes the
  row. File sync and extractor runs both skip tombstoned fingerprints, so the statement cannot be
  resurrected by another device's `MEMORY.md` push or a later extraction. This requires
  `memory:write`; a 403/401 aborts before the local file changes. Other workspaces keep their own
  local copy (their push is rejected and reported), so global delete does not rewrite teammates'
  files automatically. A later `/provon remember` with the exact same wording is rejected and rolled
  back; reword the statement to keep a related fact. There is currently no UI to undelete a
  tombstoned statement.

- **Editing an existing entry:** Provon anchors each structured bullet with its server id
  (`source="provon:<id>"`) and the fingerprint at last write (`fp="..."`). On reconcile the anchor
  decides direction: if you edit the bullet in `MEMORY.md`, the change is pushed as an update to
  the same row; if the row was edited in the Workbench, the file block is replaced in place with the
  new wording. The old wording is never pushed back as a duplicate.

Sync state (fingerprints and tombstones) lives under the Provon data directory, outside the
repository. The snapshot is frozen for the session; edits land on disk and take effect next
session. The first-turn wait for reconciliation is bounded: the local file is injected on time and
the sync finishes in the background. Concurrent processes writing the same `MEMORY.md` are
serialized with a lock file next to the document, and an unreadable file is never treated as
empty (so a permission/IO error cannot overwrite the document or create false tombstones).

Manage entries from the prompt:

```text
/provon remember [kind] <statement>   # add and push immediately (kind optional)
/provon memories                     # list entries with numbers
/provon forget <number>              # remove a local entry and tombstone it on this machine
/provon forget <number> --global     # also delete the shared project row (server tombstone)
```

`/provon status` appends the last sync result (reconciled time, read-only scope, or error).

## Automatic injection with hooks

Claude Code, CodeBuddy, Qwen Code, Qoder, and Cursor support a stdout `additionalContext`
contract (Droid accepts the session-start baseline). With the default `--memory-mode inject`, the
installer registers a session-start baseline and, on hosts with a prompt-submit event, a per-prompt
recall trigger.

```bash
provon hook install --memory-mode inject          # baseline + per-turn recall (default)
provon hook install --agent claude-code --memory-mode inject
```

On session start (`SessionStart` / `sessionStart`) the hook fetches the stable core:

1. Reads the baked project key and origin.
2. Calls `GET /v1/projects/:id/memories/context?layer=baseline` (4-second timeout).
3. Writes `hookSpecificOutput.additionalContext` in the host's nested contract.

On every prompt (`UserPromptSubmit` / Cursor `beforeSubmitPrompt`) it fetches the lean, query-ranked
recall block with `layer=recall&limit=8&q=<prompt>`. The server excludes baseline fingerprints and
returns nothing when no memory matches, so the hook writes no context in that case.

The injection is **best-effort**: any timeout, error, or empty context produces no output, so a
memory outage can never block a session or interfere with the guard path. Re-run install to change
the mode; it is idempotent and replaces only Provon-owned entries. Switching to `--memory-mode off`
removes the per-turn recall event (and the session-start memory path no longer injects), while leaving
other tools' hooks untouched.

| Host                                        | Baseline event | Per-turn recall event | Contract                                                              |
| ------------------------------------------- | -------------- | --------------------- | --------------------------------------------------------------------- |
| Claude Code                                 | `SessionStart` | `UserPromptSubmit`    | `hookSpecificOutput.additionalContext`                                |
| CodeBuddy / Qwen / Qoder                    | `SessionStart` | `UserPromptSubmit`    | `hookSpecificOutput.additionalContext`                                |
| Kimi Code / ZCode / MiniMax Code            | `SessionStart` | `UserPromptSubmit`    | `hookSpecificOutput.additionalContext`                                |
| TRAE / WorkBuddy                            | `SessionStart` | `UserPromptSubmit`    | `hookSpecificOutput.additionalContext`                                |
| Droid                                       | `SessionStart` | —                     | `hookSpecificOutput.additionalContext`                                |
| Cursor                                      | `sessionStart` | `beforeSubmitPrompt`  | Nested `hookSpecificOutput` (Third Party Hooks)                       |
| Codex                                       | —              | —                     | No verified stdout context contract; read `MEMORY.md` or the REST API |
| OpenCode / Pi / OMP / Antigravity / Copilot | —              | —                     | No context injection yet; read `MEMORY.md` or the REST API            |

> [!NOTE]
> Per-turn recall is a foreground, bounded fetch (4-second timeout) on each prompt. It reuses the
> same shared ranker and frame as the DSH recall block; only the transport differs (HTTP instead of
> local file scoring).

## MEMORY.md format

The document groups entries under the five memory categories. Each entry is one top-level bullet;
Provon anchors structured entries with a small HTML comment holding metadata (timestamp,
confidence, topics, provenance). Bullets written by hand are adopted on the next structured write
or sync. The snapshot is bounded to a character budget and framed as data, not instructions.

```markdown
## Project convention

<!-- provon-memory updated="1734000000000" confidence="0.9" -->

- Always run pnpm typecheck and pnpm test before committing.
```

The path defaults to `MEMORY.md` in the workspace root and can be overridden with the plugin
`memoryFile` setting (relative to the workspace or absolute).

The database-backed `/memories/context` endpoint powers the Claude Code / Cursor hooks. The DSH
plugin reconciles through `/memories/sync` and ranks its per-turn recall locally over the synchronized
file entries, so an extra context HTTP call is not required on every prompt. See the
[DSH plugin guide](../connect/dsh.md).

## Verify

1. Enable a memory rule and wait for a settled-conversation extraction run; confirm active memories in the Memory library, or add one with `/provon remember`.
2. Run `provon plugin install dsh --memory-mode inject` and restart dsh in a project containing `MEMORY.md`.
3. Start a new dsh session and ask a question the memory answers. The stable baseline block appears
   on the first turn; when more memories exist than fit the baseline, a query-matched recall block is
   appended for the relevant turn.
4. Check that extracted database memories appear in `MEMORY.md` after the first session and that local entries appear in the Memory library (the default key now includes `memory:write`).

## Troubleshooting

| Symptom                               | Cause                                                                                               | Fix                                                                                                                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No context appears in dsh             | Mode is `off`, no `MEMORY.md`, or no cwd resolved                                                   | Reinstall with `--memory-mode inject`; check `memoryFile` and the `/provon` status line.                                                                                  |
| File → DB entries do not appear       | Key is read-only (explicit capability set without `memory:write`)                                   | Grant `memory:write` to the project key; `/provon` reports push-forbidden and sync stays pull-only. The default key includes it.                                          |
| A deleted memory keeps returning      | It still exists in the shared database or another device pushed it back                             | Use `/provon forget <n> --global` (or delete the row in the Workbench); the server tombstone blocks sync/extraction revival. Local `forget` only tombstones this machine. |
| Baseline is stale within a session    | The stable core is frozen for prefix-cache stability                                                | Edits apply to the next session; use `/provon remember` and restart/new session to observe. Per-turn recall still re-ranks the current file entries each turn.            |
| No separate recall block appears      | The whole memory set already fits the frozen baseline, or the query shares no token with any memory | Recall intentionally excludes baseline fingerprints and is empty when nothing new matches; add enough memories to overflow the baseline or reword the prompt.             |
| Hook seems slow at startup            | Context fetch waits up to 4s                                                                        | Expected bounded wait; failures return immediately.                                                                                                                       |
| Codex/OpenCode/Pi get no auto context | No verified stdout context contract                                                                 | Read `MEMORY.md` or use the Memory REST API, or run the DSH plugin for automatic injection.                                                                               |
| A prompt feels slower with recall     | The per-turn recall fetch waits up to 4s                                                            | Expected bounded wait; a timeout or empty match returns no context and never blocks the prompt.                                                                           |
