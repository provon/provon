---
description: 'Capture a first agent trace, enable diagnostic Rules, and review the first Finding in Provon from start to finish.'
updated: 2026-12-03
---

# Provon Quickstart

By the end of this guide you will have one agent trace in the Workbench, diagnostic Rules ready to
produce Findings, and an optional repair handoff.

If you have not installed Provon yet, see [Install Provon](./install.md). If you prefer to follow the
built-in Workbench setup flow, see [Workbench onboarding](./workbench-onboarding.md).

## Prerequisites

- A Provon project in the managed Workbench or a local/self-hosted deployment. See
  [Install Provon](./install.md).
- A model-provider API key if you use the Gateway path.
- Claude Code, Codex, Cursor, OpenCode, dsh, or Pi if you use the hooks path.
- A GitHub token or OAuth app if you want to create repair issues.

<Steps>

<Step title="Open Provon">

<Tabs group="env">

<Tab label="Managed">

Open your Provon Workbench and sign in. For the public demo, use the **Open demo** link on
provon.dev. The [Workbench onboarding](./workbench-onboarding.md) walks you through creating an
organization, project, and API key.

</Tab>

<Tab label="Self-hosted">

For a one-line self-hosted install:

```bash
curl -fsSL https://provon.dev/install.sh | sh
```

Then source the generated environment file and start the server. The installer output tells you the
exact command.

For source development:

```bash
git clone https://github.com/provon/provon
cd provon
pnpm install
pnpm dev
```

Then open `http://127.0.0.1:3000`. The local development server runs the API on port `3001` by
default; the Workbench is on port `3000`.

Port depends on how you run Provon:

| Mode                                   | Workbench               | API / Gateway origin                    |
| -------------------------------------- | ----------------------- | --------------------------------------- |
| Installer production (`provon-server`) | `http://127.0.0.1:3000` | `http://127.0.0.1:3000` (single origin) |
| Source development (`pnpm dev`)        | `http://127.0.0.1:3000` | `http://127.0.0.1:3001`                 |

The `PROVON_API_URL` and `PROVON_GATEWAY_URL` examples below default to `3001` (the `pnpm dev`
split). On the installer single origin, set `PROVON_API_URL=http://127.0.0.1:3000` and
`PROVON_GATEWAY_URL=http://127.0.0.1:3000/gateway/v1`.

The local runtime stores metadata in libSQL/SQLite, telemetry in DuckDB, and blobs on the local
filesystem under `.provon/`.

</Tab>

</Tabs>

</Step>

<Step title="Create a project API key">

During onboarding the Workbench creates a project and shows an API key. If you skipped that step or
need another key:

1. Open **API keys** in the project sidebar.
2. Select **Create API key**.
3. Copy the secret when it is shown. It cannot be retrieved later.

> [!IMPORTANT]
> The secret is shown only once at creation. Store it in a secret manager before leaving the page;
> if it is lost you must rotate the key.

Set the key and the API origin for the following examples:

<Tabs group="env">

<Tab label="Managed">

```bash
export PROVON_API_KEY="your_project_api_key"
export PROVON_API_URL="https://<your-provon-api-origin>"
```

</Tab>

<Tab label="Self-hosted">

```bash
# Source development (split ports)
export PROVON_API_KEY="your_project_api_key"
export PROVON_API_URL="http://127.0.0.1:3001"

# Installer production (single origin)
# export PROVON_API_URL="http://127.0.0.1:3000"
```

The CLI appends the `/v1` API prefix itself; do not add a `/v1` suffix to `PROVON_API_URL`.

</Tab>

</Tabs>

A default project key carries seven read/invoke capabilities: `telemetry:ingest`,
`telemetry:read`, `diagnostics:read`, `gateway:invoke`, `guardrails:evaluate`,
`model-pricing:read`, and `workspace:read`. Mutation capabilities such as `diagnostics:write`, `gateway:manage`, and
`workspace:write` are not granted by default. Workbench actions such as changing Rules or
creating a repair issue use your signed-in project permissions; see [API keys](../cli/api-keys.md)
for the full capability list.

</Step>

<Step title="Capture trace evidence">

Choose the Gateway or agent hooks. Both produce project-scoped trace evidence and can block at their boundary.

<Tabs group="integration">

<Tab label="Gateway">

Open **Providers**, select a provider, and add its API key. Set the Gateway origin for your
environment:

<Tabs group="env">

<Tab label="Managed">

```bash
export PROVON_GATEWAY_URL="https://<your-provon-gateway-origin>/v1"
```

</Tab>

<Tab label="Self-hosted">

```bash
# Source development (split ports)
export PROVON_GATEWAY_URL="http://127.0.0.1:3001/gateway/v1"

# Installer production (single origin)
# export PROVON_GATEWAY_URL="http://127.0.0.1:3000/gateway/v1"
```

</Tab>

</Tabs>

Then send an OpenAI-compatible request:

```bash
curl "$PROVON_GATEWAY_URL/chat/completions" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -H "x-otel-gen-ai-conversation-id: quickstart-conversation-1" \
  -H "x-otel-gen-ai-agent-id: quickstart-agent" \
  -d '{
    "model": "replace-with-your-configured-model",
    "messages": [
      {
        "role": "user",
        "content": "Summarize why production evidence matters for coding agents."
      }
    ]
  }'
```

Replace `<configured-model-id>` with a model bound on the **Providers** page. The response should
use the familiar OpenAI
shape. Provon records the request, response, provider attempt, latency, tokens, cost, and errors
according to the project's trace-capture settings.

See the [Gateway quickstart](../ai-gateway/quickstart.md) for first-request and evidence verification,
then use the [migration guide](../ai-gateway/migration.md) for a staged production change,
[SDK integrations](../ai-gateway/integrations.md) for client configuration, and the
[Gateway overview](../ai-gateway/index.md) to find routing, governance, production, and API reference pages.
You can also run the curl examples in [`examples/gateway-endpoints`](https://github.com/provon/provon/tree/main/examples/gateway-endpoints).

</Tab>

<Tab label="Agent hooks">

Install guard and trace hooks for a local coding agent:

```bash
provon auth login
provon setup guard --agent claude-code
provon setup ingest --agent claude-code
```

Omit `--agent` to install for every detected tool. `setup guard` writes the synchronous
`PreToolUse` guard hook; `setup ingest` writes the asynchronous `PostToolUse`/`Stop` trace hooks.
Run one agent session; the trace appears in **Traces**, and a matching guardrail produces a
`provon.guard.tool_call` decision span.

If the decision API is unreachable, the guard hook follows its fail mode. The default is `open`;
reinstall with `provon setup guard --fail-mode closed` to deny instead. See
[Agent hooks](../tracing/agent-hooks.md) for supported tools, decision semantics, and
troubleshooting.

</Tab>

</Tabs>

</Step>

<Step title="Verify the trace">

Open **Traces** in the Workbench and select the new trace.

Verify that:

- the service and operation names identify the agent workload;
- model and tool spans preserve their parent-child order;
- a stable `gen_ai.conversation.id` is present for multi-turn diagnosis;
- token, cost, latency, status, and error fields appear when the source emitted them.

Telemetry ingestion is successful when the trace is visible. A healthy trace does not need to
produce a Finding.

> [!TIP]
> If the trace does not appear, confirm the API key is project-scoped and the Gateway origin matches
> `PROVON_GATEWAY_URL`, or re-run the hook installer and trust the hook. See
> [troubleshooting](./troubleshooting.md) for the full checklist.

</Step>

<Step title="Enable diagnostics">

If you followed [Workbench onboarding](./workbench-onboarding.md), you already analyzed your latest
conversation in the **Discover** step. Continue here to enable ongoing diagnosis.

Open **Findings**:

1. Leave the five built-in Rules enabled, or open **Rules** to configure them. Automatic diagnosis is on while at least one Rule is enabled.
2. Run real agent conversations that include tool use and a clear user goal.

Automatic Runs are queued after a conversation has been inactive for 10 minutes. For existing
telemetry, open **Rules** and run an enabled Rule through the backfill dialog. The dialog offers a
range (last 24 hours, 7 days, 30 days, 90 days, or all time) and defaults to the last 30 days.

Provon publishes only candidates that pass the Rule's signal and confidence thresholds. The default
Rules cover runtime reliability, tool correctness, task fulfillment, answer grounding, and safety.

See [Diagnostic rules](../findings/rules.md) for Rule configuration, confidence thresholds, and signal overrides, and [Findings](../findings/index.md) for review states and evidence.

</Step>

<Step title="Hand off a Finding to GitHub">

This step requires at least one supported Finding.

1. On the **Findings** page, open the issue tracker menu and choose **GitHub**.
2. Connect with OAuth or enter a token manually.
3. Set **Default owner** and **Default repo**, then enable the connector.
4. Return to **Findings**, expand a Finding, and select **Create repair issue**.

Provon creates a GitHub Issue with:

- a focused repair goal;
- the Finding summary and cause assessment;
- trace and span evidence links;
- a remediation hint;
- the `provon-repair` label and hidden correlation metadata.

The Finding becomes **Confirmed** and **Handed off**. Provon later records a merged pull request or
closed issue as the external resolution; it does not edit the repository itself.

</Step>

</Steps>

## Success Check

- `provon auth status` shows the active project, or the Workbench **API keys** page lists the key.
- **Traces** lists at least one trace from the Gateway or hooks with a stable conversation id.
- **Findings** produces candidates only when the conversation crosses a Rule threshold; an empty
  list on healthy traffic is expected.
- A handoff work item opens in the tracker with the Finding id and evidence links.

## Troubleshooting

| Symptom                            | Fix                                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway call returns `401` / `403` | Key lacks `gateway:invoke`; create a key with the default capabilities and bind a model in **Providers**                                                         |
| Hook decision returns `403`        | Key lacks `guardrails:evaluate`; create a key with the default capabilities and re-run `provon setup guard`                                                      |
| Trace missing after capture        | Confirm the endpoint and project; see [Troubleshooting](./troubleshooting.md)                                                                                    |
| No Finding appears after traces    | Wait the 10-minute idle delay, run a Rule backfill, or lower thresholds; see [Troubleshooting](./troubleshooting.md#no-findings-appear-from-automatic-diagnosis) |

## Optional: Use a coding agent to connect

If you use a coding agent (Claude Code, Codex, Cursor, OpenCode, dsh, or Pi), copy the
project-specific setup prompt from the Workbench **Connect** step and hand it to your coding agent.
The prompt tells the agent to inspect the codebase, choose the Gateway or hooks, and implement it
using repository conventions. The agent waits for your confirmation before making changes.

This is the fastest way to connect an existing codebase without writing the first integration
yourself.

## Optional: Seed a demo product tour

To inspect the Workbench without generating your own workload, seed an empty database before
starting the server:

```bash
pnpm seed:demo
pnpm dev
```

The seed command prints the demo account, project API key, and inserted record counts. It refuses to
write into non-empty metadata, metering, or telemetry databases.

Sign in with `demo@provon.dev` and password `provon123`.
