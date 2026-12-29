---
description: The three-step Workbench onboarding — Workspace, Connect, Rule — and how each maps to the Quickstart, traces, and Findings.
updated: 2026-12-24
---

# Workbench onboarding

First open runs **Workspace → Connect → Rule**: name the workspace, connect one agent path, and
verify the baseline rules already protecting the project. Each step maps to the
[Quickstart](./quickstart.md).

```mermaid
flowchart LR
  W["1 · Workspace<br/>org + project + key"] --> C["2 · Connect<br/>hooks/SDK/DSH"]
  C --> R["3 · Rule<br/>verify baseline rules"] --> L["Guard loop live<br/>Tasks + Findings"]
  L -->|"settled"| M["Memories"]
```

**Before you start:** managed — sign in at your Workbench (public demo: **Open demo** on provon.dev);
self-hosted — run the installer and open the Workbench URL from the logs
([Install](./install.md)).

## Step 1 — Workspace

Create an organization (members, roles, name, slug) and a project (traces, Findings, Rules).
Placeholder names are renameable in **Organization/Project settings**. Provon then generates a
project API key — copy it immediately; shown only once. Returning to the Workspace step prefills
the current names, and the Connect step can create a replacement key if the one-time secret is lost.

## Step 2 — Connect

All three options authenticate with a project API key and derive the project from it:

<Steps>
  <Step title="Agent Hook (recommended)">
    Run `provon hook install` for Claude Code, Codex, Cursor, OpenCode, Pi — every tool call is
    evaluated before it runs.
  </Step>
  <Step title="SDK">
    Use the TypeScript/Python/Go SDK and enforce `allow`/`deny` in your runtime.
  </Step>
  <Step title="DSH plugin">
    Run `provon plugin install dsh` for the native `@provon/dsh` cordis plugin: in-process decisions,
    one trace per turn.
  </Step>
</Steps>

The **Copy prompt** action gives a coding agent a project-specific brief to choose an integration
path using your conventions. Connect later from the **Finish setup** card in the sidebar — its
popover tabs hold the hooks, SDK, and DSH snippets, and **API key** opens **Settings → API keys** —
or use **Settings → API keys** and **Settings → Models** directly.

In the Provon desktop app, the Connect step leads with **Agents on this computer**: the supported
local agents found on the machine, with connect and disconnect actions scoped to the new project.
Terminal and API-key instructions sit under the collapsible **Install from the terminal or use an
API key** section; the SDK and DSH plugin guides remain available from the project setup popover.
Comparison: [Connect](../connect/index.md).

## Step 3 — Rule

Every new project starts with two deterministic protections enabled — no model key needed:

| Protection               | Rule                 | Blocks                                                          |
| ------------------------ | -------------------- | --------------------------------------------------------------- |
| **Secrets and keys**     | `secret_leak`        | API keys and credentials in prompts, tool calls, and responses. |
| **Destructive commands** | `tool_call_denylist` | Catastrophic shell commands such as `rm -rf /`.                 |

**Run check** dry-runs one built-in tool-call sample per protection against the project's saved
rules. When both samples are blocked, the step switches to its completion state — **Your guard loop
is live** (or **Your guardrails are ready** until the first traffic) — with the **Tasks** and
**Findings** entry points and **Open workspace**. Edit, disable, or extend every rule in
**Settings → Rules → Guardrails**.

## Guard loop

- **Tasks** — each run shows its trajectory and guard matches; hook/DSH runs record every evaluation
  including blocks as spans with the fired rule, and SDK callers receive the decision and ingest the
  matching span.
- **Findings** — checks cluster repeated same-kind issues into one Finding with occurrence
  count. Automatic check runs after settled conversations; run it on the latest conversation
  with `provon findings discover` ([CLI](../cli/findings.md)). Settled traces can also yield durable
  [memories](../memory/index.md), injected via [injection](../memory/injection.md).

## Success check

<CardGrid columns="3">
  <Card title="Key captured" icon="key" desc="Org/project exist; key copied before leaving."/>
  <Card title="Rule blocks" icon="shield-check" desc="Baseline protections active; sample check returns blocked."/>
  <Card title="Trace lands" icon="radar" desc="A trace with stable conversation id appears after a run."/>
</CardGrid>

## Troubleshooting

| Symptom                    | Cause                       | Fix                                                                                                           |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Baseline check **allowed** | Rule disabled or set to Log | Enable **Secrets and keys** / **Destructive commands** with **Block** in **Settings → Rules → Guardrails**    |
| No trace after Connect     | Not flushed or wrong key    | Re-run one request; verify key/project — [checklist](./troubleshooting.md#otlp-succeeds-but-no-trace-appears) |
| Tracker menu missing       | Connector not configured    | Enable token/OAuth — [repair failure](./troubleshooting.md#create-repair-issue-fails)                         |
| Local CLI can't reach app  | `PROVON_API_URL` wrong      | Managed origin with no `/v1`; see [Install](./install.md)                                                     |

## After onboarding

1. **Tasks** — open a task to inspect its run trajectory and guard matches.
2. **Settings → Rules → Guardrails** — add model-backed checks or Log-only shadow review.
3. **Settings → Rules → Checks** — [tune check rules](../checks/rules.md) for automatic analysis.
4. **Findings** — confirm/dismiss/handoff; link GitHub, GitLab, Linear, Jira from the tracker menu.

Next: the [Quickstart](./quickstart.md) or the [repair loop](../findings/repair-handoff.md).
