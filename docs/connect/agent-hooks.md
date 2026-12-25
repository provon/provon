---
description: Install Provon agent hooks for Claude Code, Codex, Cursor, OpenCode, Pi, CodeBuddy, Droid, Qwen Code, Qoder, Antigravity, Copilot CLI, Oh-My-Pi, Hermes, Kimi Code, ZCode, MiniMax Code, TRAE, and WorkBuddy — synchronous PreToolUse decisions, session evidence capture, fail modes, and memory injection.
updated: 2026-12-24
---

# Agent hooks

Agent hooks are Provon's **tool-execution boundary for local coding agents**. One install writes a
synchronous decision hook that asks Provon before a tool runs, plus evidence triggers that upload
the session as trace data. Unlike [OpenTelemetry](../tracing/opentelemetry.md), hooks can stop an
action in real time.

```mermaid
sequenceDiagram
  participant H as Host agent
  participant K as Provon hook
  participant API as Provon API
  H->>K: PreToolUse(tool call + delta)
  K->>API: POST /v1/guard
  API-->>K: allow / deny / ask
  alt deny
    K-->>H: deny reason (tool never runs)
  else allow
    K-->>H: continue
  end
  K-->>API: evidence spans (async reconciler)
```

## Install

<Steps>
  <Step title="Authenticate">
    ```bash
    provon auth login
    ```
    The installer reads the active profile, `--project` / `--api-key` flags, or
    `PROVON_API_KEY` / `PROVON_PROJECT_ID`.
  </Step>
  <Step title="Install for your agents">
    ```bash
    provon hook install                       # every detected agent
    provon hook install --agent claude-code  # one target
    provon hook install --agent opencode,pi  # comma-separated
    provon hook install --project-dir .      # repository-scoped instead of global
    ```
  </Step>
  <Step title="Trust and verify">
    Approve the hook when the host prompts (Codex records trust automatically). Run
    `provon hook status` to confirm the installed entries.
  </Step>
</Steps>

Re-running is idempotent: Provon-owned entries are replaced; other tools' hooks are untouched.

- Hermes and Kimi Code configure only user-level hooks (`~/.hermes/config.yaml` and
  `~/.kimi-code/config.toml`); `--project-dir` is ignored for them. Hermes asks for first-use
  consent per hook command, so approve the Provon entries when prompted.
- ZCode workspace hooks (`<project>/.zcode/config.json`) require review/Trust inside ZCode, and
  MiniMax Code workspace hooks (`<project>/.minimax/hooks.json`) must be enabled per project in
  MiniMax Code settings before they run.
- TRAE stores hooks in `~/.trae/hooks.json` (or `~/.trae-cn/hooks.json` for TRAE CN; `$TRAE_HOME`
  overrides) and `<project>/.trae/hooks.json`; enable hooks in TRAE Settings → Hooks before they
  run.
- Qoder's international and CN builds share one `qoder` target: the global directory resolves to
  the existing `~/.qoder` or `~/.qoder-cn` (`$QODER_CONFIG_DIR` overrides), and both use
  `<project>/.qoder/settings.json`.
- WorkBuddy (desktop app) uses the CodeBuddy engine's Claude-shaped hooks at
  `~/.workbuddy/settings.json` (`$WORKBUDDY_CONFIG_DIR`; `~/.workbuddy-ai` for the overseas
  build) and `<project>/.workbuddy/settings.json`. The standalone CodeBuddy CLI keeps its hooks in
  `~/.codebuddy/settings.json`, which the `codebuddy` target manages; the two are separate agents
  because they inject different files.

## Events installed

| Tool               | Decision event (synchronous)                         | Evidence triggers                                                                                                                                                         |
| ------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code        | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `SessionStart`, `UserPromptSubmit` (memory recall), `SessionEnd`                                                     |
| Codex              | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionStart`, `SessionEnd`                                                                          |
| Cursor             | `preToolUse`                                         | `postToolUse`, `postToolUseFailure`, `stop`, `subagentStop`, `preCompact`, `sessionStart`, `beforeSubmitPrompt` (memory recall), `sessionEnd`                             |
| OpenCode           | `tool.execute.before`                                | `tool.execute.after`, `session.idle`, compaction event                                                                                                                    |
| Pi                 | `tool_call`                                          | `tool_result`, `tool_execution_end`, `turn_end`, `agent_settled`, `session_shutdown`                                                                                      |
| CodeBuddy          | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `SessionStart`, `UserPromptSubmit` (memory recall), `SessionEnd`                                                     |
| Factory Droid      | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SubagentStop`, `PreCompact`, `SessionStart`, `SessionEnd`                                                                                         |
| Qwen Code          | `PreToolUse`                                         | `PostToolUse`, `PostToolUseFailure`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionStart`, `UserPromptSubmit` (memory recall), `SessionEnd`                |
| Qoder              | `PreToolUse`                                         | `PostToolUse`, `PostToolUseFailure`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionStart`, `UserPromptSubmit` (memory recall), `SessionEnd`                |
| Antigravity        | `PreToolUse`                                         | `PostToolUse`, `SessionStart`, `Stop`                                                                                                                                     |
| GitHub Copilot CLI | `preToolUse`                                         | `postToolUse`, `postToolUseFailure`, `agentStop`, `subagentStop`, `preCompact`, `sessionStart`, `sessionEnd`                                                              |
| Oh-My-Pi           | `tool_call`                                          | `tool_result`, `tool_execution_end`, `turn_end`, `agent_settled`, `session_shutdown`                                                                                      |
| Hermes Agent       | `pre_tool_call`                                      | `pre_llm_call`, `post_llm_call` (full conversation history in the payload)                                                                                                |
| Kimi Code CLI      | `PreToolUse`                                         | `PostToolUse`, `PostToolUseFailure`, `Stop`, `StopFailure`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionStart`, `UserPromptSubmit` (memory recall), `SessionEnd` |
| ZCode              | `PreToolUse`                                         | `PostToolUse`, `PostToolUseFailure`, `Stop`, `SessionStart`, `UserPromptSubmit` (memory recall)                                                                           |
| MiniMax Code       | `PreToolUse`                                         | `SessionStart`, `UserPromptSubmit` (memory recall), `PostToolUse`, `SubagentStop`, `Stop`, `PreCompact`, `PostCompact`, `SessionEnd`                                      |
| TRAE / TRAE CN     | `PreToolUse`                                         | `PostToolUse`, `Stop`, `SessionStart`, `UserPromptSubmit` (memory recall)                                                                                                 |
| WorkBuddy          | `PreToolUse`                                         | `PostToolUse`, `PostToolUseFailure`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionStart`, `UserPromptSubmit` (memory recall), `SessionEnd`                |
| dsh                | Use the [DSH plugin](./dsh.md) (`tools/pre-execute`) | Plugin session events                                                                                                                                                     |

> [!NOTE]
> dsh is supported only through the native [DeepSeek Harness plugin](./dsh.md)
> (`provon plugin install dsh`). `provon hook install --agent deepseek-harness` is rejected with a
> pointer to that command.

Every event invokes one hidden runtime entry, `provon hook invoke <source> <event>`. Decision
events route to the guard; the rest feed an idempotent trace reconciler with a per-conversation
lock, stable record ids, and ACK watermarks, so overlapping triggers never duplicate batches.
Ordinary evidence hooks hand off to a detached process and return immediately; `PreCompact` is a
bounded synchronous barrier that flushes evidence before the transcript is rewritten.

## Decision semantics

The hook posts the pending tool call, a stable `conversationId`, and only the new `delta` entries
since the last cursor, plus runtime posture and workspace facts. The server merges the delta with
the durable trace window. See the [Guardrail Evaluation API](../api/guardrail-evaluation.md).

| Rule result          | Hook behavior                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| Rules off            | Allow; no decision span.                                                                         |
| Audit match          | Allow; record `would_block` / `would_ask`.                                                       |
| Enforce + block      | Deny; return the rule and a bounded reason to the agent.                                         |
| Enforce + transform  | Ask on hosts that support confirmation; otherwise deny (this boundary cannot rewrite arguments). |
| Action authorization | Allow / deny / ask from the assessment and project thresholds.                                   |

Evaluated before execution: tool denylist, PII, secret leak, word list, semantic policy, and
action authorization. Rules needing request bodies or complete output (for example structured
output contracts) run only on the full model-request evaluation path.

## Fail mode and trust

```bash
provon hook install --fail-mode closed   # default is open
```

| Situation                            | `open` (default)               | `closed`                                      |
| ------------------------------------ | ------------------------------ | --------------------------------------------- |
| Decision API unreachable (transient) | Allow + record failed decision | Deny with "Provon guard could not be reached" |
| Missing key, `401` / `403`           | Always deny                    | Always deny                                   |

Configuration errors always deny regardless of fail mode. Choose `closed` when unguarded execution
during an outage is unacceptable. The hook launches the exact Node binary and CLI entry captured at
install time, so a minimal GUI `PATH` does not need a global `provon`.

## Memory injection

With the default `--memory-mode inject`, Claude Code, CodeBuddy, Droid, Qwen Code, Qoder, Kimi
Code, ZCode, MiniMax Code, TRAE, WorkBuddy, and Cursor attach bounded project memory through
`hookSpecificOutput.additionalContext` on two events:
a stable baseline at session start (`SessionStart` / `sessionStart`) and a query-ranked recall
block on every prompt (`UserPromptSubmit` / `beforeSubmitPrompt`; Droid uses session start only).
Both are projected from the same store the DSH `MEMORY.md` loop syncs, and the per-turn recall
excludes memories already in the baseline:

```bash
provon hook install --memory-mode inject   # session baseline + per-prompt recall (default)
provon hook install --memory-mode off       # no memory context; removes the recall event
```

Injection is best-effort with a 4-second timeout and never affects guarding. Codex, OpenCode, Pi,
Oh-My-Pi, Antigravity, Copilot CLI, and Hermes have no verified stdout context contract for the
injected shape; they can read `MEMORY.md` or the Memory REST API. Qwen Code and Qoder project hooks require
approving the project hook configuration or trusting the folder before they run.
Full host matrix and modes: [Memory injection](../memory/injection.md).

## Default protection for new projects

New projects receive a small high-precision blocking baseline, so the guard stops high-impact calls
with no setup:

- **Secret leakage** (`secret-leak`, block) for credentials and keys in arguments/context.
- **Catastrophic-command floor** on the tool denylist (root recursive `rm`, `mkfs`, block-device
  writes, fork bombs, and similar), matched structurally so wrappers, separators, flag reordering,
  and argv arrays are not bypassed.

Model-backed rules start audit/off because they need a model and carry false-positive cost. Edit or
disable everything in **Rules → Guardrails**. The baseline is seeded only at project creation;
existing stored configuration is never overwritten.

## Evidence in Sessions

Each decision — including an unmatched `allow` — is uploaded as a `provon.guard.tool_call` span so
the guard funnel keeps total/allowed/matched/failed denominators. It reuses the conversation's
deterministic trace id, so decision, model-review spans, and transcript land in one trace. Filter
**Sessions** by `provon.guard.tool_call`. Decision spans store rule ids and bounded reasons, not raw
tool arguments.

## Verify

1. Install for one agent: `provon hook install --agent claude-code`.
2. Ask the agent to run a tool call matching an enforced Block rule.
3. Confirm the call is denied in the host and a decision span appears in **Sessions**.
4. Switch the rule to Audit and repeat: the call proceeds with a `would_block` span.

## Troubleshooting

| Symptom                   | Likely cause                                                    | Fix                                                                       |
| ------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Installs but never denies | No enabled Block rule, all Off/Log, or key lacks `guard:invoke` | Check **Rules → Guardrails**; use a default-capability key; reinstall.    |
| Denies everything         | Broad Block rule or `closed` during outage                      | Set the rule to Log; verify API origin reachability from the agent shell. |
| Missing decision spans    | Evidence events absent or key lacks `telemetry:ingest`          | Re-run install; check key and `provon hook status`.                       |
| "Untrusted hook" prompt   | Host requires explicit approval                                 | Approve in the agent's hook/trust settings.                               |
| No memory context         | Mode `off`, no active memories, or unsupported host             | Use `--memory-mode inject` on Claude/Cursor; otherwise configure MCP.     |

## Uninstall

```bash
provon hook uninstall
```

Removes Provon-owned decision and evidence entries from the selected tools. For dsh use
`provon plugin uninstall dsh`.
