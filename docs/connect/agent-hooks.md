# Agent hooks

Agent hooks are Provon's tool-execution boundary for local coding agents. `provon setup guard`
writes a synchronous `PreToolUse` hook that asks Provon for an allow/deny decision before a tool
runs, and installs the asynchronous `PostToolUse`/`Stop` trace capture that uploads the session as
evidence. Both components are installed and removed together by the single guard setup path.

Unlike [OpenTelemetry](../tracing/opentelemetry.md), hooks can stop an action in real time.

## What gets installed

| Tool     | Guard event (synchronous)                            | Trace events              |
| -------- | ---------------------------------------------------- | ------------------------- |
| Claude   | `PreToolUse`                                         | `PostToolUse`, `Stop`     |
| Codex    | `PreToolUse`                                         | `PostToolUse`, `Stop`     |
| Cursor   | `preToolUse`                                         | `stop`, `sessionEnd`      |
| OpenCode | `tool.execute.before`                                | `session.idle` plugin     |
| dsh      | Use the [dsh bundle](./dsh.md) (`tools/pre-execute`) | Bundle session events     |
| Pi       | `tool_call`                                          | `agent_settled` extension |

> dsh is supported only through the native [DeepSeek Harness plugin](./dsh.md). It runs guard and
> trace capture in-process with full conversation context and records complete turns.
> `provon setup guard --agent deepseek-harness` prints the bundle install steps and removes the
> retired generated CLI hooks on `--uninstall`; it no longer writes spawner plugins.

Guard hooks run synchronously and must answer within the tool's hook timeout. Trace hooks hand the
payload to a detached reporter and return immediately. Plugin-based targets (OpenCode, Pi) run the
same `provon guard evaluate` entry from their native hook and translate a deny into the host's block
contract. dsh uses the in-process bundle instead of the CLI entry.

## Prerequisites

- A Provon project and a project API key with:
  - `evaluations:invoke` for the PreToolUse decision;
  - `telemetry:ingest` for decision and session evidence.
- A default project API key already includes both capabilities. Re-create older keys that predate
  `evaluations:invoke`.
- The hook launches the exact Node binary and CLI entry used at install time
  (an upgrade-stable path when available), so a minimal GUI/IDE `PATH` does not
  need a globally resolvable `provon`. The installer also prepends the Node
  directory for child scripts.
- The agent must trust the generated hook command. Codex records trust state automatically; Cursor
  and Claude may prompt on first use.

Authenticate before installing. Setup reads the active profile or the global
`--project`/`--api-key` flags; it does not read `PROVON_API_KEY` from the environment.

```bash
provon auth login
```

## Install

```bash
# Install guard hooks plus the bundled trace evidence capture
provon setup guard

# Limit to agents with --agent (repeatable or comma-separated)
provon setup guard --agent claude-code --agent codex
provon setup guard --agent opencode,pi

# Repository-scoped instead of global
provon setup guard --project-dir .
```

Re-running is idempotent: Provon-owned entries are replaced and other tools' hooks are left
untouched.

### Fail mode

If the decision API cannot be reached, the hook follows the baked fail mode:

```bash
provon setup guard --fail-mode closed
```

- `open` (default) allows the tool call and records a failed decision.
- `closed` denies the tool call with a "Provon guard could not be reached" reason.

A missing API key or a `401`/`403` from the decision API always denies, regardless of the fail mode:
those are configuration errors, not transient outages. Use `closed` when availability of the agent is
less important than preventing unguarded execution during an outage.

### Default policy for new projects

Newly provisioned projects enable a small high-precision blocking baseline, so an installed guard
stops the highest-impact calls without extra setup:

- **Secret leakage** (`secret-leak`, block) for credentials and keys in tool arguments/context;
- a **catastrophic-command floor** on the tool-call denylist (root recursive `rm`, `mkfs`, direct
  block-device writes, fork bombs, and similar). The baseline uses structural shell matching so
  common wrappers, separators, flag reordering, root aliases, and argv arrays are not bypassed by
  literal string variants.

Model-backed / semantic rules remain audit-or-off because they need a model and carry false-positive
cost. Every rule is editable or disable-able in **Rules → Guardrails**. The baseline is seeded only
when a project is created; existing projects keep their stored rule configuration and are never
overwritten. dsh defaults to `mode: protect`; the CLI hook always enforces the server decision.

## Decision semantics

The hook calls `POST /v1/eval` with a `tool_call_pre` envelope: a stable `conversationId`, the exact
pending tool call, and only the new `delta` transcript entries since the previous `cursor`, plus
runtime posture, workspace facts, and project instructions. The server merges the delta with the
durable trace window (trace ingestion is required and is the single store); the hook persists its
cursor on disk so short-lived hook processes do not resend or duplicate entries. The request is not
an OpenAI chat request body and does not contain the pending call inside the transcript. See
[Guardrail Evaluation API](../api/guardrail-evaluation.md) for the full contract.

| Case                                  | Hook result                                                                                              |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Guardrails `off`                      | Allow; no decision span.                                                                                 |
| `audit` with a match                  | Allow; record an audit decision with `would_block`/`would_ask`.                                          |
| `enforce` with a `block`              | Deny; return the rule and a bounded reason to the agent.                                                 |
| `enforce` with a `transform`          | Ask when the host supports confirmation; otherwise deny, because this boundary cannot rewrite arguments. |
| `enforce` with `action-authorization` | Allow, deny, or ask based on the assessment and the project thresholds.                                  |

The following rules are evaluated before execution: tool-call denylist, PII, secret leak, word list,
semantic policy, and action authorization. Rules that require request bodies or complete output (for
example structured output contracts) are available only on the full model-request evaluation path.

## Evidence

Each decision — including an unmatched `allow` — is uploaded as a `provon.guard.tool_call` span so
the guard funnel keeps its total/allowed/matched/failed denominator. The span reuses the
transcript projection's deterministic trace id for the conversation, so the decision, the model
review spans, and the surrounding transcript land in the same trace:

- tool name, source, session id, and cwd;
- decision (`allow`/`deny`/`ask`), status, mode, matched flag, and would-block/would-ask flags;
- rule id, action, and a bounded reason;
- risk level, user authorization, and p-deny when the authorization review runs.

The existing transcript hooks upload the surrounding run. In the Workbench, open the session trace
to see the guard decision alongside the tool call, or filter **Traces** by the
`provon.guard.tool_call` operation.

## Verify

1. Install hooks for one tool: `provon setup guard --agent claude-code`.
2. Run a session and ask the agent to call a tool that matches an enforced rule.
3. Confirm the tool call is denied in the agent, and a decision span appears in **Traces**.
4. Switch the rule to Audit and repeat; the call should proceed with a `would_block` span.

## Troubleshooting

| Symptom                                | Likely cause                                                                                | Fix                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Hook installs but never denies         | No enabled Block rule matches, every rule is Off/Log, or the key lacks `evaluations:invoke` | Check the rule status/action on **Rules → Guardrails**; create a key with the default capabilities; re-install |
| Hook denies everything                 | A broad rule with a Block action, or fail mode `closed` during an outage                    | Review the rule; set its action to Log; confirm the API origin is reachable from the agent shell               |
| Decision spans are missing             | Trace companion not installed, or `telemetry:ingest` missing                                | Re-run `provon setup guard`; check the project key and `provon setup status`                                   |
| Agent reports an untrusted hook        | The agent requires explicit trust for new commands                                          | Approve the Provon hook in the agent's hook/trust settings; Codex trust is written automatically               |
| Tool arguments contain secrets in logs | The agent or reporter logged the raw payload                                                | Decision spans store rule ids and bounded reasons, not tool arguments; check the agent's own logging settings  |

## Uninstall

```bash
provon setup guard --uninstall
```

Removes the integrated guard and trace components' Provon-owned hooks from the selected tools.
