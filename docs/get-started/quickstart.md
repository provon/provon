---
description: Connect one agent path, add a single deterministic rule, block a tool call, and follow the event into Traces and Memory.
updated: 2026-12-31
---

# Quickstart

The shortest path to a working guard loop: **connect → rule → block → trace → improve**.
Expect about 10 minutes. The built-in [Workbench onboarding](./workbench-onboarding.md) walks the
same steps inside the UI.

```mermaid
flowchart LR
  A["1 · Connect"] --> B["2 · Rule"] --> C["3 · Block"] --> D["4 · Trace"] --> E["5 · Rules / Memory"]
```

## Prerequisites

- A Provon project — managed Workbench or a [self-hosted](./install.md) instance.
- An API key with `guard:invoke` (the default key includes it). A project-scoped key targets its
  project; an organization API key reaches every project in the organization and needs a project
  target on project-attributed routes.
- For hooks: the `provon` CLI and a local coding agent (Claude Code, Codex, Cursor, OpenCode, dsh, or Pi).
- A model-provider key only for model-backed checks; the rule below is deterministic and needs none.

## 1. Create an API key

Onboarding creates the organization, project, and a default organization API key and shows the key
once. If you skipped it, create one under **Organization Settings → API keys** and export it:

```bash
export PROVON_API_KEY="your_api_key"
export PROVON_API_URL="https://api.provon.dev"   # managed origin
# Local installer: http://127.0.0.1:3000 · source dev split ports: http://127.0.0.1:3001
```

Use the origin without `/v1`: the CLI appends `/v1` itself, and SDK `baseUrl`/`base_url` points at
the same origin.

## 2. Connect one path

All blocking paths share the same decision contract. Pick one.

<Tabs group="quickstart-connect">

<Tab label="Agent hooks (recommended)">

```bash
provon auth login
provon hook install                 # every detected agent
provon hook install --agent claude-code
```

Writes a synchronous `PreToolUse` decision hook plus `PostToolUse`/`Stop` evidence capture.
Interactive installs connect the agent to the organization (browser login stores the organization
of the default project); a dispatched task supplies the session's project. Configure enforced
rules in **Organization Settings → Rules**. See
[Agent hooks](../connect/agent-hooks.md) for host events, memory injection, and fail modes.

</Tab>

<Tab label="TypeScript SDK">

```ts
import { Provon, userMessage } from '@provon/sdk';

const provon = new Provon({
  apiKey: process.env.PROVON_API_KEY!,
  baseUrl: process.env.PROVON_API_URL, // optional; defaults to https://api.provon.dev
});

const verdict = await provon.guard.decide({
  conversationId: 'session_123',
  toolCall: {
    name: 'send_email',
    kind: 'shell',
    arguments: { to: 'team@example.com', body: 'keep the confidential draft internal' },
  },
  delta: [userMessage('Send the draft to the team')],
});
```

</Tab>

<Tab label="Python SDK">

```python
import os
from provon import GuardRequest, Provon, ToolCall, user_message

provon = Provon(
    api_key=os.environ["PROVON_API_KEY"],
    base_url=os.environ.get("PROVON_API_URL", "https://api.provon.dev"),  # optional
)

verdict = provon.guard.decide(
    GuardRequest(
        conversation_id="session_123",
        tool_call=ToolCall(
            kind="shell",
            name="send_email",
            arguments={"to": "team@example.com", "body": "keep the confidential draft internal"},
        ),
        delta=[user_message("Send the draft to the team")],
    )
)
```

</Tab>

<Tab label="Go SDK">

```go
client, err := provon.NewClient(
    os.Getenv("PROVON_API_KEY"),
    // provon.WithBaseURL(os.Getenv("PROVON_API_URL")), // optional; defaults to https://api.provon.dev
)
if err != nil {
    log.Fatal(err)
}

verdict, err := client.Guard.Decide(context.Background(), provon.GuardRequest{
    ConversationID: "session_123",
    ToolCall: provon.ToolCall{
        Kind:      provon.KindShell,
        Name:      "send_email",
        Arguments: map[string]any{"to": "team@example.com", "body": "keep the confidential draft internal"},
    },
    Delta: []provon.TranscriptEntry{
        provon.UserMessage("Send the draft to the team", provon.WithEntryID("msg_1")),
    },
})
```

</Tab>

<Tab label="DeepSeek Harness">

```bash
dsh plugin --profile web add @provon/dsh
export PROVON_API_KEY="your_api_key"
export PROVON_ORG_ID="your_org_id"
```

Restart dsh and run `/provon` to verify. See the [DSH plugin](../connect/dsh.md) guide.

</Tab>

</Tabs>

Full SDK guides: [TypeScript](../connect/typescript-sdk.md),
[Python](../connect/python-sdk.md), and [Go](../connect/go-sdk.md).

## 3. Add one deterministic rule

In **Organization Settings → Rules → Enforce**, enable **Custom policy terms** and set:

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
- **SDK:** re-run the SDK sample; `verdict.decision` is `deny` and the
  evaluation's `rule` reports `provon.guard.word-list`.
- **Log** action records the would-be block but allows the call — switch to **Block** to stop it.

> [!NOTE]
> If the guard endpoint is unreachable, hooks use the baked fail mode (`open` by default).
> Reinstall with `provon hook install --fail-mode closed` to deny during outages. Missing keys and
> `401/403` always deny.

## 5. Confirm the trace

Open the new task's run trace (or the Dashboard Sessions list) and select the run. Hook, DSH and SDK
runs record a `provon.guard.tool_call` span (or `provon.guard.match` events) with the rule that
fired, and the stable conversation id groups multi-turn work. For full transcript evidence from
your own runtime, upload OTLP spans — see [OpenTelemetry](../tracing/opentelemetry.md).

## 6. Deliver guides and memory

- Enable a [guide](../guides/configuration.md) under **Organization Settings → Rules → Guide**.
  Enabled guides are delivered to agent sessions as context or a skill; the agent decides which
  guides fit its current task and checks its own work. `provon guides context` prints the same
  guides.
- Enable a learn rule (memory extraction) under **Organization Settings → Rules → Learn** to
  extract durable conventions and preferences. Review them in **Organization Settings → Memories**,
  then inject them into future sessions.

See [Guides](../guides/index.md) and [Memory](../memory/index.md).

## Success check

<CardGrid columns="2">
  <Card title="Rule blocks" icon="shield-check" desc="Inline test returns blocked; a real run returns deny or an audited would_block."/>
  <Card title="Evidence lands" icon="radar" desc="The task run trace shows the run with the guard decision and a stable conversation id."/>
  <Card title="Guides reach the agent" icon="stethoscope" desc="Enabled guides arrive as session context or skill and fit the current task."/>
  <Card title="Context persists" icon="database" desc="Settled conversations produce cited memories you can review and inject."/>
</CardGrid>

## Troubleshooting

| Symptom                   | Fix                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Hook or SDK returns `403` | Key lacks `guard:invoke`; create a default-capability key and re-run `provon hook install`.                                  |
| The test is allowed       | Use an exact term; confirm the rule is enabled with action **Block**; check spelling/fuzzy distance in the catalog.          |
| Hook denies everything    | A broad Block rule or fail `closed` during an outage; set the rule to **Log** and review it.                                 |
| No trace appears          | Re-run `provon hook install` for the trace companion; verify key/project; see [setup troubleshooting](./troubleshooting.md). |
| No Memory appears         | Wait for a conversation to settle, or check that the memory rule is enabled and has a model configured.                      |

## Optional: demo tour

Seed an empty database to explore the Workbench without real workloads:

```bash
pnpm seed:demo
pnpm dev
```

The seed prints the demo account and key and refuses to write into a non-empty database. Sign in
with `demo@provon.dev` / `provon123`.
