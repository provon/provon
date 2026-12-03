---
name: agents-memory-updater
description: Proactively maintain AGENTS.md from within the current conversation. Whenever durable user preferences or workspace facts surface during a session, update AGENTS.md in place. Use when new stable information emerges in the chat, or when the user asks to "update AGENTS.md", "remember this", "sync what we just agreed on", "refresh project memory", or similar.
---

# AGENTS.md memory updater

Proactively keep **`AGENTS.md`** up to date by noticing durable information as it emerges in the current conversation and merging it into the file. While you work, or when asked, you read AGENTS.md, distill what was just learned, patch the file in place, and move on.

## When to Use

**Trigger proactively during a session** whenever the user says something that is durable and reusable, for example:

- States or repeats a preference ("I always want...", "don't use X", "reply in Chinese", "prefer Y style").
- Corrects you in a way that generalizes beyond the immediate task ("next time do it this way", "we don't use that pattern here").
- Shares a stable workspace/project fact ("the API lives at...", "we deploy via `make deploy`", "monorepo layout is...", "tests are pytest").
- Explicitly asks you to remember something ("remember that...", "note this down", "for future reference...").

**Also trigger on demand** when the user says things like "update AGENTS.md", "sync memory", "record what we just decided", "refresh AGENTS.md".

Do **not** trigger for one-off debugging, throwaway commands, transient errors, or anything that clearly won't matter next session. Do not interrupt multi-step task flow to update AGENTS.md — batch updates until a natural pause (end of task, between steps, user says "thanks"/"done").

## Workflow

### Step 1 — Read AGENTS.md

1. Read `AGENTS.md`.
2. If it does not exist, create it

### Step 2 — Review the current conversation

Look back over the recent turns in this conversation for **new, durable, high-signal** items that are not already captured in AGENTS.md:

- **User preferences** — stated preferences, generalizable corrections, style/language/tooling choices the user has settled on.
- **Workspace facts** — project structure, commands, conventions, endpoints, build/test/deploy flows, key file locations, naming patterns, team conventions.

**Exclude**:

- One-off instructions ("run this once", "just this time").
- Transient debugging context (specific error messages, stack traces, temp file paths).
- Process chatter ("I'll run that now", "done", "thanks").
- Secrets, credentials, tokens, API keys, or personal data the user didn't explicitly ask to remember.
- Speculative inferences — only record what the user actually stated or clearly demonstrated.

When the same preference/fact was already learned previously, treat this occurrence as reinforcement (maybe bump its prominence) but do not add a duplicate.

### Step 3 — Merge into AGENTS.md

1. Classify each new item under **Learned User Preferences** or **Learned Workspace Facts**.
2. Merge against existing bullets:
   - Semantically equivalent bullet already exists → skip.
   - Existing bullet is **contradicted** by new evidence → update it in place (newer wins).
   - Otherwise append.
   - Cap each section at 12 bullets; when over, drop the stalest / least reinforced.
3. Use plain bullet points only (`- <statement>`). Write concise, self-contained statements an agent could act on next session without context. No sub-bullets, tables, timestamps, confidence tags, or metadata.
4. Do not add new sections beyond the two listed; preserve user-authored sections exactly.
5. Write AGENTS.md back in place — patch the diff; never rewrite unrelated content.

### Step 4 — Resume or report

- If triggered proactively mid-session: perform the merge silently (or with a one-line note like "noted in AGENTS.md") and continue the task. Do not dump a summary or derail the conversation.
- If triggered explicitly by the user: briefly report bullets added / updated per section.
- If nothing new was learned (AGENTS.md already covers it, or nothing durable surfaced):
  - Proactive case: say nothing, just continue.
  - Explicit case: reply exactly `No high-signal memory updates.`

## Guardrails

- **In-place edits only** — patch AGENTS.md; never regenerate it from scratch.
- **Privacy first** — skip anything that looks like a secret. When in doubt, leave it out.
- **Bounded size** — at most 12 bullets per section; the file must stay skimmable.
- **Don't be noisy** — proactive updates should be near-invisible to the user. The goal is a well-maintained file, not a running commentary.
- **Accuracy over recall** — if you're unsure whether something is durable or one-off, leave it out. It's better to miss an item than to pollute AGENTS.md with noise.
- **Idempotent by semantics** — noticing the same fact twice doesn't create a duplicate bullet.
