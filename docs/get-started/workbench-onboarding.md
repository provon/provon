---
description: The four-step Workbench onboarding — Workspace, Connect, Rule, Discover — and how each maps to the Quickstart, traces, and Findings.
updated: 2026-12-19
---

# Workbench onboarding

First open runs **Workspace → Connect → Rule → Discover**: connect one agent path, enable one simple
rule, and watch a block become a trace signal. Each step maps to the [Quickstart](./quickstart.md).

```mermaid
flowchart LR
  W["1 · Workspace<br/>org + project + key"] --> C["2 · Connect<br/>hooks/API/DSH"]
  C --> R["3 · Rule<br/>block one term"] --> D["4 · Discover<br/>trace + Finding"]
  D -->|"settled"| M["Memories"]
```

**Before you start:** managed — sign in at your Workbench (public demo: **Open demo** on provon.dev);
self-hosted — run the installer and open the Workbench URL from the logs
([Install](./install.md)).

## Step 1 — Workspace

Create an organization (members, roles, name, slug) and a project (traces, Findings, Rules).
Placeholder names are renameable in **Organization/Project settings**. Provon then generates a
project API key — copy it immediately; shown only once.

## Step 2 — Connect

All three options speak `POST /v1/guard` with the project derived from the key:

<Steps>
  <Step title="Agent Hook (recommended)">
    Run `provon hook install` for Claude Code, Codex, Cursor, OpenCode, Pi — every tool call is
    evaluated before it runs.
  </Step>
  <Step title="HTTP API & SDK">
    Call Guard API with cURL or the TypeScript/Python/Go SDK and enforce `allow`/`deny` in your
    runtime.
  </Step>
  <Step title="DSH plugin">
    Run `provon plugin install dsh` for the native `@provon/dsh` cordis plugin: in-process decisions,
    one trace per turn.
  </Step>
</Steps>

The **Copy prompt** action gives a coding agent a project-specific brief to install hooks using your
conventions. Connect later via the top-bar **Connect** popover, **API keys**, or
**Settings → Models**. Comparison: [Connect](../connect/index.md).

## Step 3 — Rule

Enable **Custom policy terms** — deterministic, no model key:

1. Keep the suggested term or type your own (comma-separated).
2. **Create & enable rule** saves it in **Enforce** mode.
3. The panel runs a sample `send_email` call containing the term and shows **blocked**; repeat with
   **Test a call**.

Catalog and Log/Block/Redact actions: **Rules → Guardrails** (`/rules?family=guardrails`).

## Step 4 — Discover

- **Traces** — hook/DSH runs record every evaluation including blocks as spans with the fired rule;
  direct API/SDK callers receive the decision and ingest the matching span.
- **Findings** — diagnosis clusters repeated same-kind issues into one Finding with occurrence count.

**Analyze a past conversation → Find Findings** runs enabled diagnostic Rules against the latest
conversation and verifies project routing, stable identity, and reconstructable trajectory. Settled
traces can also yield durable [memories](../memory/index.md), injected via
[injection](../memory/injection.md). Empty results can be correct — see
[No Findings appear](./troubleshooting.md#no-findings-appear-from-automatic-diagnosis).

## Success check

<CardGrid columns="2">
  <Card title="Key captured" icon="key" desc="Org/project exist; key copied before leaving."/>
  <Card title="Rule blocks" icon="shield-check" desc="Rule active; inline sample returns blocked."/>
  <Card title="Trace lands" icon="radar" desc="A trace with stable conversation id appears after a run."/>
  <Card title="Diagnosis honest" icon="stethoscope" desc="Find Findings lists candidates or empties on healthy traffic."/>
</CardGrid>

## Troubleshooting

| Symptom                   | Cause                           | Fix                                                                                                           |
| ------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Inline test **allowed**   | Term differs or action **Log**  | Exact term; onboarding saves block; check **Rules → Guardrails**                                              |
| No trace after Connect    | Not flushed or wrong key        | Re-run one request; verify key/project — [checklist](./troubleshooting.md#otlp-succeeds-but-no-trace-appears) |
| Find Findings empty       | Healthy conversation/thresholds | Check Rules/thresholds in **Rules → Diagnostics** (`/rules?family=diagnostics`)                               |
| Tracker menu missing      | Connector not configured        | Enable token/OAuth — [repair failure](./troubleshooting.md#create-repair-issue-fails)                         |
| Local CLI can't reach app | `PROVON_API_URL` wrong          | Managed origin with no `/v1`; see [Install](./install.md)                                                     |

## After onboarding

1. **Traces** — inspect trajectory and guard matches.
2. **Rules → Guardrails** — add model-backed checks or Log-only shadow review.
3. **Rules → Diagnostics** — enable a diagnostic Rule for automatic analysis.
4. **Findings** — confirm/dismiss/handoff; link GitHub, GitLab, Linear, Jira from the tracker menu.

Next: the [Quickstart](./quickstart.md) or the [repair loop](../findings/repair-handoff.md).
