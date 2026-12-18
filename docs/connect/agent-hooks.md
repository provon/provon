# Agent hooks

The Agent Hook is Provon's tool-execution boundary for local coding agents. `provon hook install`
writes a synchronous `PreToolUse` hook that asks Provon for an allow/deny decision before a tool
runs, and the asynchronous `PostToolUse`/`Stop` capture that uploads the session as evidence. The
decision and evidence event sets are installed and removed together as one integration.

Unlike [OpenTelemetry](../tracing/opentelemetry.md), hooks can stop an action in real time.

## What gets installed

| Tool     | Decision event (synchronous)                         | Evidence triggers                                                                                       |
| -------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Claude   | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `SessionStart`, `SessionEnd`                       |
| Codex    | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionStart`, `SessionEnd`        |
| Cursor   | `preToolUse`                                         | `postToolUse`, `postToolUseFailure`, `stop`, `subagentStop`, `preCompact`, `sessionStart`, `sessionEnd` |
| OpenCode | `tool.execute.before`                                | `tool.execute.after`, `session.idle`, compaction event                                                  |
| dsh      | Use the [dsh plugin](./dsh.md) (`tools/pre-execute`) | Plugin session events                                                                                   |
| Pi       | `tool_call`                                          | `tool_result`, `tool_execution_end`, `turn_end`, `agent_settled`, `session_shutdown`                    |

> dsh is supported only through the native [DeepSeek Harness plugin](./dsh.md), installed with
> `provon plugin install dsh`. It runs decisions and trace capture in-process with full
> conversation context and records complete turns. `provon hook install --agent deepseek-harness`
> is rejected with a pointer to the plugin command.

Decision hooks run synchronously and must answer within the tool's hook timeout.
Ordinary evidence hooks hand the payload to a detached reconciler and return
immediately; `PreCompact` is a bounded synchronous barrier so the final evidence
is flushed before the transcript can be rewritten. Every installed event invokes
the same hidden runtime entry, `provon hook invoke <source> <event>`, which
routes `preToolUse` to the decision path and the other events to the trace
reconciler. The reconciler uses a per-conversation lock, stable record IDs, and
ACK watermarks so overlapping triggers do not create duplicate batches.
Plugin-based targets (OpenCode, Pi) run that entry from their native hook and
translate a deny into the host's block contract. dsh uses the in-process bundle
instead of the CLI entry.

## Prerequisites

- A Provon project and a project API key with:
  - `guard:invoke` for the PreToolUse decision;
  - `telemetry:ingest` for decision and session evidence.
- A default project API key already includes both capabilities. Re-create older keys that predate
  `guard:invoke`.
- The hook launches the exact Node binary and CLI entry used at install time
  (an upgrade-stable path when available), so a minimal GUI/IDE `PATH` does not
  need a globally resolvable `provon`. The installer also prepends the Node
  directory for child scripts.
- The agent must trust the generated hook command. Codex records trust state automatically; Cursor
  and Claude may prompt on first use.

Authenticate before installing. Install reads the active profile, the global
`--project`/`--api-key` flags, or the `PROVON_API_KEY` / `PROVON_PROJECT_ID` environment variables.

```bash
provon auth login
```

## Install

```bash
# Install the Agent Hook: decision events plus bundled evidence capture
provon hook install

# Limit to agents with --agent (repeatable or comma-separated)
provon hook install --agent claude-code --agent codex
provon hook install --agent opencode,pi

# Repository-scoped instead of global
provon hook install --project-dir .
```

Re-running is idempotent: Provon-owned entries are replaced and other tools' hooks are left
untouched.

### Fail mode

If the decision API cannot be reached, the hook follows the baked fail mode:

```bash
provon hook install --fail-mode closed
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

The hook calls `POST /v1/guard` with the pending-tool-call envelope: a stable `conversationId`, the exact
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

The existing transcript hooks upload the surrounding run. Child spans are sent
once after OTLP acceptance; the mutable root span is sent when its content
changes or when a turn/compaction/session boundary forces a final aggregate.
In the Workbench, open the session trace to see the guard decision alongside
the tool call, or filter **Traces** by the `provon.guard.tool_call` operation.

## Verify

1. Install the hook for one tool: `provon hook install --agent claude-code`.
2. Run a session and ask the agent to call a tool that matches an enforced rule.
3. Confirm the tool call is denied in the agent, and a decision span appears in **Traces**.
4. Switch the rule to Audit and repeat; the call should proceed with a `would_block` span.

## Troubleshooting

| Symptom                                | Likely cause                                                                          | Fix                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Hook installs but never denies         | No enabled Block rule matches, every rule is Off/Log, or the key lacks `guard:invoke` | Check the rule status/action on **Rules → Guardrails**; create a key with the default capabilities; re-install |
| Hook denies everything                 | A broad rule with a Block action, or fail mode `closed` during an outage              | Review the rule; set its action to Log; confirm the API origin is reachable from the agent shell               |
| Decision spans are missing             | Evidence events not installed, or `telemetry:ingest` missing                          | Re-run `provon hook install`; check the project key and `provon hook status`                                   |
| Agent reports an untrusted hook        | The agent requires explicit trust for new commands                                    | Approve the Provon hook in the agent's hook/trust settings; Codex trust is written automatically               |
| Tool arguments contain secrets in logs | The agent or reporter logged the raw payload                                          | Decision spans store rule ids and bounded reasons, not tool arguments; check the agent's own logging settings  |

## Uninstall

```bash
provon hook uninstall
```

Removes the integrated hook's Provon-owned decision and evidence entries from the selected tools.
Use `provon plugin uninstall dsh` for the DeepSeek Harness plugin.
