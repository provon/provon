---
description: The three-step Workbench onboarding — Project, Connect, Rule — and how each maps to the Quickstart and traces.
updated: 2026-12-31
---

# Workbench onboarding

First open runs **Project → Connect → Rule**: name the project, connect one agent path, and
verify the baseline rules already protecting it. Each step maps to the
[Quickstart](./quickstart.md). Projects created later from the project switcher, the organization
page, or a `?createProject=1` link use the same **New project** view and continue through the same
Connect → Rule steps.

```mermaid
flowchart LR
  W["1 · Project<br/>org + project + key"] --> C["2 · Connect<br/>hooks/SDK/DSH"]
  C --> R["3 · Rule<br/>verify baseline rules"] --> L["Guard loop live<br/>Tasks + Memory"]
  L -->|"settled"| M["Memories"]
```

**Before you start:** managed — sign in at your Workbench (public demo: **Open demo** on provon.dev);
self-hosted — run the installer and open the Workbench URL from the logs
([Install](./install.md)).

## Step 1 — Project

Type the project name; the form previews the derived project URL slug and the organization it
lands in. On first open the organization name is prefilled and editable, and Provon creates the
organization (members, roles, name, slug, and the organization Rules, Models, and Memories), the
project (traces, tasks), and a default organization API key — copy it immediately; shown only
once. Both names are renameable in **Organization/Project settings**. Returning to the Project step
prefills the current names, and the Connect step can create a replacement key if the one-time
secret is lost.

## Step 2 — Connect

All three options authenticate with an API key from the organization. Hooks and the DSH plugin
connect the organization — a dispatched task supplies the session's project — while SDK calls
target a project with a project-scoped key or a per-call project id:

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
popover tabs hold the hooks, SDK, and DSH snippets, and **API key** opens
**Organization Settings → API keys**. Model configuration lives under
**Organization Settings → Models**.

In the Provon desktop app, the Connect step leads with **Agents on this computer**: the supported
local agents found on the machine, with connect and disconnect actions scoped to the organization
being set up. In **Organization Settings → Agents → Providers**, select an agent to check its
desktop connections, runner availability, and task dispatch setting. **View devices** opens the
computers for that agent. Use the provider's setup action to connect it.

**Devices** shows task-runner computers, including CLI-only runners, and desktop connections.
Expand a runner to see its last heartbeat, version, and reported models. Use **Add device** for
Desktop or Terminal setup. On a registered runner's host computer, an organization admin can
start an offline runner from Provon Desktop. **Disconnect agents** revokes the selected desktop
integration credential. To stop a task runner, run `provon runner stop` on its host computer.
SDK and DSH plugin guides are available from the project setup popover. Comparison:
[Connect](../connect/index.md).

## Step 3 — Rule

A new organization's Rules document starts with two deterministic protections enabled — no model
key needed:

| Protection               | Rule                 | Blocks                                                          |
| ------------------------ | -------------------- | --------------------------------------------------------------- |
| **Secrets and keys**     | `secret_leak`        | API keys and credentials in prompts, tool calls, and responses. |
| **Destructive commands** | `tool_call_denylist` | Catastrophic shell commands such as `rm -rf /`.                 |

**Run check** dry-runs one built-in tool-call sample per protection against the organization's
saved rules. When both samples are blocked, the step switches to its completion state — **Your
guard loop is live** (or **Your guardrails are ready** until the first traffic) — with the
**Tasks** entry point and **Open workspace**. Edit, disable, or extend every rule in
**Organization Settings → Rules → Enforce**.

## Guard loop

- **Tasks** — each run shows its trajectory and guard matches; hook/DSH runs record every evaluation
  including blocks as spans with the fired rule, and SDK callers receive the decision and ingest the
  matching span.
- **Guide** — enabled guides are injected into agent session context; the agent decides
  which guides fit its task and checks its own work ([CLI](../cli/guides.md)). Settled
  conversations can also yield durable [memories](../memory/index.md), injected via
  [injection](../memory/injection.md).

## Success check

<CardGrid columns="3">
  <Card title="Key captured" icon="key" desc="Org/project exist; key copied before leaving."/>
  <Card title="Rule blocks" icon="shield-check" desc="Baseline protections active; sample check returns blocked."/>
  <Card title="Trace lands" icon="radar" desc="A trace with stable conversation id appears after a run."/>
</CardGrid>

## Troubleshooting

| Symptom                    | Cause                       | Fix                                                                                                                  |
| -------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Baseline check **allowed** | Rule disabled or set to Log | Enable **Secrets and keys** / **Destructive commands** with **Block** in **Organization Settings → Rules → Enforce** |
| No trace after Connect     | Not flushed or wrong key    | Re-run one request; verify key/project — [checklist](./troubleshooting.md#otlp-succeeds-but-no-trace-appears)        |
| Local CLI can't reach app  | `PROVON_API_URL` wrong      | Managed origin with no `/v1`; see [Install](./install.md)                                                            |

## After onboarding

1. **Tasks** — open a task to inspect its run trajectory and guard matches.
2. **Organization Settings → Rules → Enforce** — add model-backed guardrails or Log-only shadow review.
3. **Organization Settings → Rules → Guide** — [tune guides](../guides/configuration.md) delivered to agents.

Next: the [Quickstart](./quickstart.md) or [Memory](../memory/index.md).
