---
description: Connect one agent path, add a single deterministic rule, block a tool call, and follow the event into Traces, Findings, and Memory.
updated: 2026-12-19
---

# Quickstart

The shortest path to a working guard loop: **connect → rule → block → trace → improve**.
Expect about 10 minutes. The built-in [Workbench onboarding](./workbench-onboarding.md) walks the
same steps inside the UI.

```mermaid
flowchart LR
  A["1 · Connect"] --> B["2 · Rule"] --> C["3 · Block"] --> D["4 · Trace"] --> E["5 · Finding / Memory"]
```

## Prerequisites

- A Provon project — managed Workbench or a [self-hosted](./install.md) instance.
- A project API key with `guard:invoke` (the default project key includes it).
- For hooks: the `provon` CLI and a local coding agent (Claude Code, Codex, Cursor, OpenCode, dsh, or Pi).
- A model-provider key only for model-backed checks; the rule below is deterministic and needs none.

## 1. Create an API key

Onboarding creates a project and shows the key once. If you skipped it, create one under
**API keys** in the project sidebar and export it:

```bash
export PROVON_API_KEY="your_project_api_key"
export PROVON_API_URL="https://api.provon.dev"   # managed origin
# Local installer: http://127.0.0.1:3000 · source dev split ports: http://127.0.0.1:3001
```

The CLI appends `/v1` itself — do not add `/v1` to `PROVON_API_URL`.

## 2. Connect one path

All three blocking paths call the same `POST /v1/guard` contract. Pick one.

<Tabs group="quickstart-connect">

<Tab label="Agent hooks (recommended)">

```bash
provon auth login
provon hook install                 # every detected agent
provon hook install --agent claude-code
```

Writes a synchronous `PreToolUse` decision hook plus `PostToolUse`/`Stop` evidence capture.
Configure enforced rules in **Workbench → Rules**. See [Agent hooks](../connect/agent-hooks.md)
for host events, memory injection, and fail modes.

</Tab>

<Tab label="Guard API / curl">

```bash
curl -sS "$PROVON_API_URL/v1/guard" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "conversationId": "session_123",
    "delta": [
      { "id": "msg_1", "kind": "user", "source": "root_user", "text": "Send the draft to the team" }
    ],
    "toolCall": {
      "callId": "call_1",
      "kind": "shell",
      "name": "send_email",
      "arguments": { "to": "team@example.com", "body": "keep the confidential draft internal" }
    }
  }'
```

Typed wrappers exist for [TypeScript](../connect/typescript-sdk.md),
[Python](../connect/python-sdk.md), and [Go](../connect/go-sdk.md).

</Tab>

<Tab label="DeepSeek Harness">

```bash
dsh plugin --profile web add @provon/dsh
export PROVON_API_KEY="your_project_api_key"
```

Restart dsh and run `/provon` to verify. See the [DSH plugin](../connect/dsh.md) guide.

</Tab>

</Tabs>

## 3. Add one deterministic rule

In **Rules → Guardrails**, enable **Custom policy terms** and set:

| Field  | Value          |
| ------ | -------------- |
| Terms  | `confidential` |
| Action | **Block**      |
| Mode   | **Enforce**    |

Local word matching needs no provider key. Save, then use **Test a call** with a `send_email`
sample containing the term — the result must read **blocked**. Full parameters:
[rule catalog](../guardrails/rules.md).

## 4. Trigger a block

- **Hooks:** run a real task whose tool call contains the term; the hook returns a deny reason and
  the tool never executes.
- **Guard API:** re-run the curl; the response contains `"decision": "deny"` and
  `"rule": { "pluginId": "provon.guard.word-list" }`.
- **Log** action records the would-be block but allows the call — switch to **Block** to stop it.

> [!NOTE]
> If the decision API is unreachable, hooks use the baked fail mode (`open` by default).
> Reinstall with `provon hook install --fail-mode closed` to deny during outages. Missing keys and
> `401/403` always deny.

## 5. Confirm the trace

Open **Traces** and select the new run. Hook and DSH runs record a `provon.guard.tool_call` span
(or `provon.guard.match` events) with the rule that fired, and the stable conversation id groups
multi-turn work. Raw HTTP/SDK callers get the decision directly; to see it in Traces, upload the
matching OTLP span — see [OpenTelemetry](../tracing/opentelemetry.md).

## 6. Turn repetition into Findings and Memory

- Enable a diagnostic rule under **Rules → Diagnostics**. After a conversation settles, diagnosis
  clusters repeated same-kind issues into one **Finding** with an occurrence count. Healthy
  traffic producing no Finding is expected.
- Enable a memory rule under **Rules → Memory** to extract durable conventions and preferences.
  Review them in **Memory**, then inject them into future sessions.

See [Findings](../findings/index.md), [Memory](../memory/index.md), and
[repair handoff](../findings/repair-handoff.md).

## Success check

<CardGrid columns="2">
  <Card title="Rule blocks" icon="shield-check" desc="Inline test returns blocked; a real run returns deny or an audited would_block."/>
  <Card title="Evidence lands" icon="radar" desc="Traces contains the run with the guard decision and a stable conversation id."/>
  <Card title="Improvement starts" icon="stethoscope" desc="Repeated failures cluster into a Finding after diagnosis runs."/>
  <Card title="Context persists" icon="database" desc="Settled conversations produce cited memories you can review and inject."/>
</CardGrid>

## Troubleshooting

| Symptom                      | Fix                                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Hook or API returns `403`    | Key lacks `guard:invoke`; create a default-capability key and re-run `provon hook install`.                                  |
| The test is allowed          | Use an exact term; confirm the rule is enabled with action **Block**; check spelling/fuzzy distance in the catalog.          |
| Hook denies everything       | A broad Block rule or fail `closed` during an outage; set the rule to **Log** and review it.                                 |
| No trace appears             | Re-run `provon hook install` for the trace companion; verify key/project; see [setup troubleshooting](./troubleshooting.md). |
| No Finding or Memory appears | Wait for the idle run or trigger a historical scan; check thresholds and model configuration.                                |

## Optional: demo tour

Seed an empty database to explore the Workbench without real workloads:

```bash
pnpm seed:demo
pnpm dev
```

The seed prints the demo account and key and refuses to write into a non-empty database. Sign in
with `demo@provon.dev` / `provon123`.
