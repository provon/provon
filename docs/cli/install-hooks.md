---
description: 'Install the integrated guard and trace-evidence hooks for a coding agent through provon setup guard.'
updated: 2026-12-17
---

# Setup CLI

`provon setup` is the single entry point for connecting a coding agent to Provon. The guard
integration is one product path: the synchronous `PreToolUse` hook evaluates each tool call
against your Rules and can block it, while the companion trace capture uploads the session
evidence that guard decisions, Findings, and the Traces view read. There is no standalone
trace-only setup or transcript backfill command.

```bash
provon setup guard
```

Running bare `provon setup` performs the same guard installation with default options.

> This page is the command reference. For the end-to-end walkthrough, supported agents, event
> mappings, and fail modes, see [Agent hooks](../connect/agent-hooks.md) and
> [Connect your agent](../connect/index.md).

## Agents

`--agent` is repeatable and accepts comma-separated values:

```bash
provon setup guard --agent claude-code --agent codex
provon setup guard --agent opencode,pi
```

Generated hook agents are `claude-code`, `codex`, `cursor`, `opencode`, and `pi`.

DeepSeek Harness (`deepseek-harness`) is integrated through the native
[@provon/dsh bundle](../connect/dsh.md), which guards calls in-process with full
conversation context and records complete turn traces. `provon setup guard
--agent deepseek-harness` does not write spawner plugins; it prints the bundle
install steps and removes any retired generated hooks when you pass
`--uninstall`.

Omitting `--agent` auto-detects installed agents. An explicitly named agent is always configured,
even when detection misses it; `--all` opts every supported agent into a bare run.

## Installation

`provon setup guard` installs both hook components for each selected agent:

- `PreToolUse` guard hooks that block or allow a tool call before it runs.
- `PostToolUse`/`Stop` (or agent-equivalent) trace hooks that upload the session as evidence.

Hooks auto-detect installed agents from config directories or commands on `PATH`; skipped tools are
listed with a reason. Use `--all` to write every supported hook target, or name agents explicitly
with `--agent`.

Guard installation accepts the decision fail mode:

```bash
provon setup guard --fail-mode closed
```

- `open` (default) allows the tool call when the decision API cannot be reached.
- `closed` denies the tool call with a "Provon guard could not be reached" reason.

A missing API key or a `401`/`403` from the decision API always denies, regardless of the fail mode.
See [Agent hooks](../connect/agent-hooks.md) for decision semantics and supported events.

### Project-Level Install

By default hooks are written to the user's global config. Scope them to one repository:

```bash
provon setup guard --project-dir /path/to/project
```

dsh has no project-level generated hook; its bundle is installed into a dsh profile globally, and `--project-dir` is ignored for the dsh guidance/cleanup path.

### Uninstall

Remove the integrated guard and trace hooks together:

```bash
provon setup guard --uninstall
```

`--uninstall` accepts the same `--agent` and `--project-dir` filters. Only Provon-owned entries are
removed; other tools' hooks and unrelated config keys are preserved. For Codex, trust-state entries
are re-synced to the remaining hooks.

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

The `provon ingest trace` argv entry remains as the hidden runtime target invoked by installed
hooks; it is not a manual command and has no standalone setup path.

## Prerequisites

1. Resolve a project API key before setup. Setup reads the `--project` / `--api-key` flags,
   `PROVON_PROJECT_ID` / `PROVON_API_KEY`, or the active profile:

   ```bash
   provon auth token set --api-key "$PROVON_API_KEY" --project "$PROVON_PROJECT_ID"
   ```

   A browser-login credential (`provon auth login`) authenticates API commands but cannot be
   baked into hooks; hook commands write files with no key and refuse installation instead.

2. Hook credentials need:
   - `evaluations:invoke` for the PreToolUse decision;
   - `telemetry:ingest` for decision and session evidence.

   The default project API key includes both. Re-create older keys that predate
   `evaluations:invoke`.

3. The `provon` binary must be resolvable by the agent shell; the installer records the command
   path at install time.

4. Inspect the resulting installation at any time (read-only, no network):

   ```bash
   provon setup status
   provon setup status --project-dir .
   ```

   The response lists each supported agent, whether it was detected, and whether its `guard` /
   `trace` component is installed, plus the credential context used by Setup.

## Success Check

1. Setup output lists `installed` targets and an empty `skipped` list for the tools you expect.
2. Run one agent turn in a supported tool; a new conversation appears in **Traces**.
3. Trigger a tool call that matches an enforced rule; the agent blocks it and a
   `provon.guard.tool_call` span records the decision.
4. Manual guard sanity check:

   ```bash
   echo '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' \
     | PROVON_TRACE_DEBUG=1 PROVON_TRACE_SYNC=1 \
       provon guard evaluate claude PreToolUse
   ```

## Troubleshooting

| Symptom                                | Likely cause                                                                            | Fix                                                                                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup.hooks.unknown_agent`            | Agent id has no hook support                                                            | Use `claude-code`, `codex`, `cursor`, `opencode`, `deepseek-harness`, or `pi`                                                                                          |
| `setup.hooks.missing_project_api_key`  | Only a browser-login credential was available                                           | `provon auth token set --api-key <key> --project <id>`, then reinstall                                                                                                 |
| `MISSING_PROJECT_ID`                   | No project in flags or profile                                                          | `provon project use <id>`, `provon auth token set`, or pass `--project <id>`                                                                                           |
| `TARGET_CONFLICT`                      | Hooks already report another project                                                    | Re-run with `--append`, or uninstall the existing target                                                                                                               |
| Target listed under `skipped`          | Tool not detected                                                                       | Verify the tool exists, or use `--all` (or an explicit `--agent`)                                                                                                      |
| Hook installs but never denies         | No enabled Block rule matches, every rule is Off/Log, or key lacks `evaluations:invoke` | Check rule status/action on **Rules → Guardrails**; create a key with the default capabilities; re-run setup                                                           |
| Hook denies everything                 | A broad rule with a Block action, or fail mode `closed` during an outage                | Review the rule; set it to Log; check the API origin from the agent shell                                                                                              |
| dsh guard/trace not active after setup | `deepseek-harness` is bundle-only; setup prints guidance instead of writing hooks       | Install [@provon/dsh](../connect/dsh.md) into the profile and restart dsh; remove any retired CLI hooks with `provon setup guard --agent deepseek-harness --uninstall` |
| Codex hooks parked as pending trust    | Codex was running during setup                                                          | Re-run `provon setup guard --agent codex`                                                                                                                              |
| Duplicate traces for one session       | Two targets report the same project                                                     | Uninstall hooks and reinstall a single target; remove stale plugin files                                                                                               |
