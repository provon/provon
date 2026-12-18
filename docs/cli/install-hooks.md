---
description: 'Install the integrated guard and trace-evidence hooks for a coding agent through provon hook install.'
updated: 2026-12-17
---

# Hook CLI

`provon hook` is the single entry point for connecting a coding agent to Provon. The Agent Hook is
one product path: the synchronous `PreToolUse` event evaluates each tool call against your Rules and
can block it, while the companion evidence capture uploads the session that decisions, Findings, and
the Traces view read. There is no standalone trace-only command or transcript backfill command.

```bash
provon hook install
```

> This page is the command reference. For the end-to-end walkthrough, supported agents, event
> mappings, and fail modes, see [Agent hooks](../connect/agent-hooks.md) and
> [Connect your agent](../connect/index.md).

## Agents

`--agent` is repeatable and accepts comma-separated values:

```bash
provon hook install --agent claude-code --agent codex
provon hook install --agent opencode,pi
```

Hook agent ids are `claude-code`, `codex`, `cursor`, `opencode`, and `pi`.

DeepSeek Harness (`deepseek-harness`) is not a hook target: it is integrated through the native
[@provon/dsh plugin](../connect/dsh.md), managed by `provon plugin install dsh`, which evaluates
calls in-process with full conversation context and records complete turn traces. Passing
`--agent deepseek-harness` to `provon hook install` fails with a pointer to the plugin command.

Omitting `--agent` auto-detects installed agents. An explicitly named agent is always configured,
even when detection misses it; `--all` opts every supported agent into a bare run.

## Installation

`provon hook install` installs one integrated hook set for each selected agent:

- One synchronous pre-tool decision hook that blocks or allows a tool call before it runs.
- Result, turn-settle, subagent, compaction, session-start, and session-end triggers that feed one
  idempotent trace reconciler with lock, ACK watermarks, and stable record IDs.

Hooks auto-detect installed agents from config directories or commands on `PATH`; skipped tools are
listed with a reason. Use `--all` to write every supported hook target, or name agents explicitly
with `--agent`.

Guard installation accepts the decision fail mode:

```bash
provon hook install --fail-mode closed
```

- `open` (default) allows the tool call when the decision API cannot be reached.
- `closed` denies the tool call with a "Provon guard could not be reached" reason.

A missing API key or a `401`/`403` from the decision API always denies, regardless of the fail mode.
See [Agent hooks](../connect/agent-hooks.md) for decision semantics and supported events.

### Project-Level Install

By default hooks are written to the user's global config. Scope them to one repository:

```bash
provon hook install --project-dir /path/to/project
```

dsh has no project-level hook; its plugin is installed into a dsh profile globally via
`provon plugin install dsh`.

### Uninstall

Remove the integrated decision and evidence hook entries together:

```bash
provon hook uninstall
```

`hook uninstall` accepts the same `--agent` and `--project-dir` filters. Only Provon-owned entries
are removed; other tools' hooks and unrelated config keys are preserved. For Codex, trust-state
entries are re-synced to the remaining hooks.

## Trace Options

The bundled trace capture accepts the recording options:

| Option                                        | Purpose                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| `--project-dir <path>`                        | Install into project-level directories instead of global config          |
| `--agent <id>`                                | Limit setup to these agents (repeatable or comma-separated)              |
| `--all`                                       | Include agents that are not detected on disk                             |
| `--mode <coding\|coding_write\|in_repo\|all>` | Recording mode; default `all`                                            |
| `--report-level <full\|summary>`              | `full` (default) or `summary`                                            |
| `--disable <0\|1>`                            | Install trace entries switched off; default `0`                          |
| `--append`                                    | Add an additional reporting target instead of replacing the existing one |
| `--repo <slug>`                               | Record a repository selector (repeatable)                                |
| `--path <dir>`                                | Record a directory selector (repeatable)                                 |
| `--skill <name>` / `--skill-keyword <kw>`     | Record skill selectors (repeatable)                                      |
| `--mcp <name>`                                | Record an MCP selector (repeatable)                                      |
| `--keyword <kw>` / `--cli <name>`             | Record content/command selectors (repeatable)                            |

The selectors are stored inside the baked `PROVON_TRACE_CONFIG` target record; treat them as recorded
metadata rather than a guaranteed runtime filter in the current build.

The `hook invoke` argv entry remains as the hidden runtime target invoked by installed
hooks; it is not a manual command and has no standalone setup path.

## Prerequisites

1. Resolve a project API key before install. Install reads the `--project` / `--api-key` flags,
   `PROVON_PROJECT_ID` / `PROVON_API_KEY`, or the active profile:

   ```bash
   provon auth token set --api-key "$PROVON_API_KEY" --project "$PROVON_PROJECT_ID"
   ```

   A browser-login credential (`provon auth login`) authenticates API commands but cannot be
   baked into hooks; hook commands write files with no key and refuse installation instead.

2. Hook credentials need:
   - `guard:invoke` for the PreToolUse decision;
   - `telemetry:ingest` for decision and session evidence.

   The default project API key includes both. Re-create older keys that predate
   `guard:invoke`.

3. The `provon` binary must be resolvable by the agent shell; the installer records the command
   path at install time.

4. Inspect the resulting installation at any time (read-only, no network):

   ```bash
   provon hook status
   provon hook status --project-dir .
   ```

   The response lists each supported agent, whether it was detected, and whether its `guard` /
   `trace` event sets are installed, plus the credential context used by install.

## Success Check

1. Install output lists `installed` targets and an empty `skipped` list for the tools you expect.
2. Run one agent turn in a supported tool; a new conversation appears in **Traces**.
3. Trigger a tool call that matches an enforced rule; the agent blocks it and a
   `provon.guard.tool_call` span records the decision.
4. Manual guard sanity check:

   ```bash
   echo '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' \
     | PROVON_TRACE_DEBUG=1 PROVON_TRACE_SYNC=1 \
       provon hook invoke claude preToolUse
   ```

## Troubleshooting

| Symptom                                | Likely cause                                                                      | Fix                                                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `hook.install.unknown_agent`           | Agent id has no hook support                                                      | Use `claude-code`, `codex`, `cursor`, `opencode`, or `pi`; use `provon plugin install dsh` for DeepSeek Harness                   |
| `hook.install.dsh_uses_plugin`         | `deepseek-harness` was passed to `hook install`                                   | Run `provon plugin install dsh`                                                                                                   |
| `hook.install.missing_project_api_key` | Only a browser-login credential was available                                     | `provon auth token set --api-key <key> --project <id>`, then reinstall                                                            |
| `MISSING_PROJECT_ID`                   | No project in flags or profile                                                    | `provon project use <id>`, `provon auth token set`, or pass `--project <id>`                                                      |
| `TARGET_CONFLICT`                      | Hooks already report another project                                              | Re-run with `--append`, or uninstall the existing target                                                                          |
| Target listed under `skipped`          | Tool not detected                                                                 | Verify the tool exists, or use `--all` (or an explicit `--agent`)                                                                 |
| Hook installs but never denies         | No enabled Block rule matches, every rule is Off/Log, or key lacks `guard:invoke` | Check rule status/action on **Rules → Guardrails**; create a key with the default capabilities; re-run `provon hook install`      |
| Hook denies everything                 | A broad rule with a Block action, or fail mode `closed` during an outage          | Review the rule; set it to Log; check the API origin from the agent shell                                                         |
| dsh decision/trace not active          | `deepseek-harness` uses the plugin, not a CLI hook                                | Run `provon plugin install dsh --profile <name>` and restart dsh; remove any retired CLI hooks with `provon plugin uninstall dsh` |
| Codex hooks parked as pending trust    | Codex was running during setup                                                    | Re-run `provon hook install --agent codex`                                                                                        |
| Duplicate traces for one session       | Two targets report the same project                                               | Uninstall hooks and reinstall a single target; remove stale plugin files                                                          |
