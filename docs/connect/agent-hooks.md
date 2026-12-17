# Agent hooks

Agent hooks are Provon's tool-execution boundary for local coding agents. `provon setup guard`
writes a synchronous `PreToolUse` hook that asks Provon for an allow/deny decision before a tool
runs; `provon setup ingest` writes asynchronous trace hooks that upload the session as evidence. The two
components are independent; select both in `provon setup` or run both subcommands.

Unlike [OpenTelemetry](../tracing/opentelemetry.md) or [transcript backfill](../tracing/agent-transcripts.md), hooks
can stop an action in real time.

## What gets installed

| Tool     | Guard event (synchronous) | Trace events              |
| -------- | ------------------------- | ------------------------- |
| Claude   | `PreToolUse`              | `PostToolUse`, `Stop`     |
| Codex    | `PreToolUse`              | `PostToolUse`, `Stop`     |
| Cursor   | `preToolUse`              | `stop`, `sessionEnd`      |
| OpenCode | `tool.execute.before`     | `session.idle` plugin     |
| dsh      | `tools/pre-execute`       | none (guard-only)         |
| Pi       | `tool_call`               | `agent_settled` extension |

> For dsh, use the [DeepSeek Harness plugin](./dsh.md) instead. It runs guard and
> trace capture in-process and records complete turns; the generated dsh hooks are guard-only.

Guard hooks run synchronously and must answer within the tool's hook timeout. Trace hooks hand the
payload to a detached reporter and return immediately. Plugin-based targets (OpenCode, dsh, Pi) run
the same `provon guard evaluate` entry from their native hook and translate a deny into the host's
block contract; dsh's persisted session log is not read by this build's trace handler, so the
generated dsh hooks are guard-only for live capture.

## Prerequisites

- A Provon project and a project API key with:
  - `evaluations:invoke` for the PreToolUse decision;
  - `telemetry:ingest` for decision and session evidence.
- A default project API key already includes both capabilities. Re-create older keys that predate
  `evaluations:invoke`.
- The `provon` binary must be resolvable from the agent's non-interactive shell. The installer
  prepends the Node directory that contains it.
- The agent must trust the generated hook command. Codex records trust state automatically; Cursor
  and Claude may prompt on first use.

Authenticate before installing. Both commands read the active profile or the global
`--project`/`--api-key` flags; they do not read `PROVON_API_KEY` from the environment.

```bash
provon auth login
```

## Install

```bash
# Install guard and trace hooks separately (or select both in `provon setup`)
provon setup guard
provon setup ingest

# Limit to agents with --agent (repeatable or comma-separated)
provon setup guard --agent claude-code --agent codex
provon setup ingest --agent opencode,pi

# Repository-scoped instead of global
provon setup guard --project-dir .
provon setup ingest --project-dir .
```

Re-running is idempotent: Provon-owned entries of that component are replaced, the other component
and other tools' hooks are left untouched.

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

Each decision is uploaded as a `provon.guard.tool_call` span with:

- tool name, source, session id, and cwd;
- decision (`allow`/`deny`/`ask`), status, mode, matched flag, and would-block/would-ask flags;
- rule id, action, and a bounded reason;
- risk level, user authorization, and p-deny when the authorization review runs.

The existing transcript hooks upload the surrounding run. In the Workbench, filter **Traces** by the
`provon.guard.tool_call` operation to review decisions.

## Verify

1. Install hooks for one tool: `provon setup guard --agent claude-code` and
   `provon setup ingest --agent claude-code`.
2. Run a session and ask the agent to call a tool that matches an enforced rule.
3. Confirm the tool call is denied in the agent, and a decision span appears in **Traces**.
4. Switch the rule to Audit and repeat; the call should proceed with a `would_block` span.

## Troubleshooting

| Symptom                                | Likely cause                                                                                | Fix                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Hook installs but never denies         | No enabled Block rule matches, every rule is Off/Log, or the key lacks `evaluations:invoke` | Check the rule status/action on **Rules → Guardrails**; create a key with the default capabilities; re-install |
| Hook denies everything                 | A broad rule with a Block action, or fail mode `closed` during an outage                    | Review the rule; set its action to Log; confirm the API origin is reachable from the agent shell               |
| Decision spans are missing             | PostToolUse/Stop trace hooks not installed, or `telemetry:ingest` missing                   | Re-run the install; check the project key; see [Ingest sync](../cli/sync.md) for upload diagnostics            |
| Agent reports an untrusted hook        | The agent requires explicit trust for new commands                                          | Approve the Provon hook in the agent's hook/trust settings; Codex trust is written automatically               |
| Tool arguments contain secrets in logs | The agent or reporter logged the raw payload                                                | Decision spans store rule ids and bounded reasons, not tool arguments; check the agent's own logging settings  |

## Uninstall

```bash
provon setup guard --uninstall
provon setup ingest --uninstall
```

Each command removes only its own component's Provon-owned hooks from the selected tools.
