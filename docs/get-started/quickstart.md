---
description: 'Connect one agent path, add a single deterministic rule, block a tool call, and follow the event into Traces and Findings.'
updated: 2026-12-12
---

# Quickstart

This is the shortest path to a working guard loop with Provon:

1. Connect one integration — agent hooks are fastest for coding agents; the Guard API or SDK works
   for your own runtime.
2. Add **one** deterministic rule (block a term) — no model provider key required.
3. Trigger the rule and confirm the call is blocked.
4. Open the resulting **Trace**, then let diagnosis cluster recurring issues into a **Finding**.

The built-in [Workbench onboarding](./workbench-onboarding.md) walks the same steps inside the UI.
For the full integration comparison see [Connect your agent](../connect/index.md).

## Prerequisites

- A Provon project in the managed Workbench or a self-hosted deployment. See
  [Install Provon](./install.md).
- A project API key with `guardrails:evaluate` (the default project key includes it).
- For the hooks path: the `provon` CLI and a local coding agent (Claude Code, Codex, Cursor,
  OpenCode, dsh, or Pi).
- A model-provider key only if you use model-backed checks; configure it under Workbench
  **Settings → Models**. The rule in this guide is deterministic and needs none.

## Step 1: Create a project API key

Onboarding creates a project and shows the key once. If you skipped it:

1. Open **API keys** in the project sidebar.
2. Select **Create API key** and copy the secret — it cannot be shown again.

Export it for the examples:

```bash
export PROVON_API_KEY="your_project_api_key"
# Managed Guard API origin:
export PROVON_API_URL="https://api.provon.dev"
# Local source dev (split ports): http://127.0.0.1:3001
# Local installer (single origin): http://127.0.0.1:3000
```

The CLI appends `/v1` itself; do not add a `/v1` suffix to `PROVON_API_URL`.

## Step 2: Connect one path

Choose the path that matches your agent. The three blocking integrations call the same
`POST /v1/guardrails/evaluate` contract.

<Tabs group="connect">

<Tab label="Agent hooks (recommended)">

Install the synchronous guard hook and the trace hooks for a coding agent:

```bash
provon auth login
provon setup guard
provon setup ingest
```

Omit agent flags to install for every detected tool, or target one:

```bash
provon setup guard --agent claude-code
provon setup ingest --agent claude-code
```

`setup guard` writes a `PreToolUse` hook that asks Provon before a tool runs; `setup ingest` writes
`PostToolUse`/`Stop` hooks that upload the session as trace evidence. See
[Agent hooks](../connect/agent-hooks.md) for supported tools, event mapping, and fail modes.

</Tab>

<Tab label="Guard API / curl">

Call the decision endpoint directly with the pending tool call as an evidence envelope:

```bash
curl -sS "$PROVON_API_URL/v1/guardrails/evaluate" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "stage": "pre_tool_use",
    "pending_tool_call": {
      "call_id": "call_1",
      "kind": "shell",
      "name": "send_email",
      "arguments": { "to": "team@example.com", "body": "keep the confidential draft internal" }
    },
    "conversation": {
      "transcript": [
        { "kind": "user", "source": "root_user", "text": "Send the draft to the team" }
      ]
    }
  }'
```

The typed [TypeScript](../connect/typescript-sdk.md), [Python](../connect/python-sdk.md), and [Go](../connect/go-sdk.md) SDKs
wrap the same call. See the [Guard API](../connect/guard-api.md) guide.

</Tab>

<Tab label="DeepSeek Harness">

Install the `@provon/dsh` bundle into the dsh profile you run and set `PROVON_API_KEY`:

```bash
dsh plugin --profile web add @provon/dsh
export PROVON_API_KEY="your_project_api_key"
```

Restart dsh and run `/provon` to verify the connection. See the
[DSH plugin](../connect/dsh.md) guide.

</Tab>

</Tabs>

## Step 3: Add one deterministic rule

In the Workbench open **Rules → Guardrails** (or use the onboarding **Rule** step) and enable the
**Custom policy terms** rule:

- Terms: `confidential`
- Action: **Block**
- Mode: **Enforce**

This rule matches the term in tool arguments and messages using local word matching, so it needs no
provider key. Save it, then use **Test a call** with a `send_email` sample containing the term; the
result should read **blocked**. The full rule catalog and parameter reference are in
[Guardrails](../guardrails/index.md) and the [rule catalog](../guardrails/rules.md).

## Step 4: Trigger a block

- **Hooks:** run a real agent task that causes a tool call containing the term. The hook returns a
  deny reason and the tool does not execute.
- **Guard API:** re-run the curl above; the response contains `"decision": "deny"` with
  `"rule": { "plugin_id": "provon.guard.word-list" }`.
- **Log action** records the would-be block but allows the call; set the rule's action to
  **Block** to actually stop it.

If the decision API is unreachable, hooks follow the configured fail mode (`open` by default;
reinstall with `provon setup guard --fail-mode closed` to deny).

## Step 5: Confirm the trace

Open **Traces** and select the new run. Hook and DSH runs record a `provon.guard.tool_call` span
(or `provon.guard.match` events on the span) with the rule that fired. Verify the tool/model spans
keep their order and that a stable conversation id is present for multi-turn diagnosis.

A raw HTTP/SDK integration receives the decision directly; to surface it in Traces, ingest the
matching OTLP span — see [OpenTelemetry](../tracing/opentelemetry.md). Passive OTLP and transcript
ingest observe but never block.

## Step 6: Turn recurring blocks into Findings

Enable at least one diagnostic Rule on **Rules → Diagnostics** (`/rules?family=diagnostics`, or
**Configure rules** on the Findings page). Automatic diagnosis runs after a conversation is idle;
for existing traces, run a Rule through the Historical scan dialog. Provon publishes only candidates
that pass the signal and confidence thresholds, and clusters repeated same-kind issues into **one
Finding** with an occurrence count. A healthy conversation producing no Finding is expected.

Review the Finding against its cited evidence, then optionally create a repair work item in
GitHub, GitLab, Linear, or Jira. See [Findings](../findings/index.md) and
[Repair handoff](../findings/repair-handoff.md).

## Success check

- The first rule is active and the inline test returns **blocked**.
- One representative run shows a `deny` decision (or an audited `would_block`).
- **Traces** contains the run with the guard decision and a stable conversation id.
- Repeated failures cluster into a Finding once a diagnostic Rule runs; an empty result on healthy
  traffic is not a failure.

## Troubleshooting

| Symptom                   | Fix                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Hook or API returns `403` | Key lacks `guardrails:evaluate`; create a default-capability key and re-run `provon setup guard`                                   |
| The test is allowed       | Use an exact term and confirm the rule is enabled with action **Block**; check the spelling and fuzzy distance in the rule catalog |
| Hook denies everything    | A broad rule with a Block action or fail `closed` during an outage; set the rule to **Log** and review it                          |
| No trace appears          | Install `provon setup ingest`, verify the key/project, and see [Troubleshooting](./troubleshooting.md)                             |
| No Finding appears        | Wait for the idle run, run a Rule backfill, or adjust thresholds; see [Findings troubleshooting](../findings/troubleshooting.md)   |

## Optional: seed a demo tour

To inspect the Workbench without generating your own workload, seed an empty database before starting
the server:

```bash
pnpm seed:demo
pnpm dev
```

The seed prints the demo account, project API key, and record counts, and refuses to write into
non-empty databases. Sign in with `demo@provon.dev` / `provon123`.
