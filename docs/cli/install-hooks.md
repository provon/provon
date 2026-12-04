---
description: 'Install Provon Gateway, guard hooks, or trace hooks for a coding agent through the single provon setup entry point.'
updated: 2026-12-03
---

# Setup CLI

`provon setup` is the single entry point for connecting a coding agent to Provon. It branches into
the AI Gateway, the synchronous guard boundary, or asynchronous trace capture.

| Command                | What it configures                       |
| ---------------------- | ---------------------------------------- |
| `provon setup gateway` | Route model calls through the AI Gateway |
| `provon setup guard`   | Synchronous PreToolUse guard hooks       |
| `provon setup ingest`  | Asynchronous trace hooks                 |

Every subcommand accepts the same `--agent <id>` option, so the usage is identical across paths.

## Interactive Setup

Run `provon setup` with no arguments in a terminal. It opens a checklist: use ↑/↓ to move,
space to select or clear a path, `a` to toggle all, or type a selection such as `1,3`,
`guard ingest`, or `gateway,ingest`, then press enter to confirm.

```text
? What do you want to set up?
❯ ◉ AI Gateway — route model calls
  ◯ Guard hooks — block tool calls before they run
  ◯ Trace hooks — capture agent sessions
↑/↓ move · space toggle · a all · type 1,3 or names · enter confirm
```

At least one path must be selected. Selections run in dependency order: Gateway first, then guard,
then ingest. Select both `guard` and `ingest` to install both hook components. In a non-interactive
shell the prompt is skipped and the command returns `setup.choice_required`; pass a selection such
as `provon setup 1,3`, or one or more subcommands instead.

## Agents

`--agent` uses the same ids as `provon setup gateway`. It is repeatable and accepts comma-separated
values:

```bash
provon setup gateway --agent claude-code
provon setup guard --agent claude-code --agent codex
provon setup ingest --agent opencode,pi
```

Hook-supported agents are `claude-code`, `codex`, `cursor`, `opencode`, `deepseek-harness`, and
`pi`. Gateway-supported agents are `claude-code`, `antigravity-cli`, `codex`, `pi`,
`deepseek-harness`, `opencode`, `hermes`, `openclaw`, and `kimi-code`.

> For DeepSeek Harness, prefer the native [DeepSeek Harness plugin](../tracing/deepseek-harness.md).
> The generated dsh hooks are guard-only for live capture and must not run alongside the bundle.

Omitting `--agent` auto-detects installed agents. An explicitly named agent is always configured,
even when detection misses it; `--all` opts every supported agent into a bare run.

## Gateway

```bash
provon setup gateway
provon setup gateway --agent claude-code
provon setup gateway --dry-run
```

The Gateway path writes the agent's provider configuration, provisions or reuses a project API key,
and exports `PROVON_API_KEY`. See [Gateway commands](./gateway.md) for provider and routing
management after setup.

## Hooks

Guard and trace installation are independent. Run both commands when you want both components, or
select both in the interactive prompt:

```bash
provon setup guard
provon setup ingest
```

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
See [Agent hooks](../tracing/agent-hooks.md) for decision semantics and supported events.

### Project-Level Install

By default hooks are written to the user's global config. Scope them to one repository:

```bash
provon setup guard --project-dir /path/to/project
provon setup ingest --project-dir /path/to/project
```

dsh has no project-level config and is skipped for `--project-dir` runs.

### Uninstall

Remove only the selected component:

```bash
provon setup guard --uninstall
provon setup ingest --uninstall
```

`--uninstall` accepts the same `--agent` and `--project-dir` filters. Only Provon-owned entries of
the selected component are removed; other tools' hooks, the other component's hooks, and unrelated
config keys are preserved. For Codex, trust-state entries are re-synced to the remaining hooks.

## Trace Options

`provon setup ingest` accepts the trace recording options:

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

## Prerequisites

1. Resolve a project API key before setup. Setup reads the `--project` / `--api-key` flags,
   `PROVON_PROJECT_ID` / `PROVON_API_KEY`, or the active profile:

   ```bash
   provon auth token set --api-key "$PROVON_API_KEY" --project "$PROVON_PROJECT_ID"
   ```

   A browser-login credential (`provon auth login`) authenticates API commands but cannot be
   baked into hooks; hook commands write files with no key and refuse installation instead.

2. Hook credentials need:
   - `guardrails:evaluate` for the PreToolUse decision;
   - `telemetry:ingest` for decision and session evidence.

   The default project API key includes both. Re-create older keys that predate
   `guardrails:evaluate`.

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

| Symptom                               | Likely cause                                                           | Fix                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `setup.choice_required`               | Bare `provon setup` ran without an interactive terminal                | Run `provon setup gateway\|guard\|ingest`, or pass a selection such as `provon setup 1,3`                                   |
| `setup.hooks.unknown_agent`           | Agent id has no hook support                                           | Use `claude-code`, `codex`, `cursor`, `opencode`, `deepseek-harness`, or `pi`                                               |
| `setup.hooks.missing_project_api_key` | Only a browser-login credential was available                          | `provon auth token set --api-key <key> --project <id>` or `provon setup gateway`, then reinstall                            |
| `MISSING_PROJECT_ID`                  | No project in flags or profile                                         | `provon project use <id>`, `provon auth token set`, or pass `--project <id>`                                                |
| Target listed under `skipped`         | Tool not detected                                                      | Verify the tool exists, or use `--all` (or an explicit `--agent`)                                                           |
| Hook installs but never denies        | Guardrails off, no rule matches, or key lacks `guardrails:evaluate`    | Check **Guardrails** mode; create a key with the default capabilities; re-run setup                                         |
| Hook denies everything                | Enforce mode with a broad rule, or fail mode `closed` during an outage | Review the rule; switch to Audit; check the API origin from the agent shell                                                 |
| No traces for dsh                     | The generated dsh trace hook does not read dsh session logs            | Install the [DeepSeek Harness plugin](../tracing/deepseek-harness.md); keep the CLI guard only if you cannot use the bundle |
| Codex hooks parked as pending trust   | Codex was running during setup                                         | Re-run `provon setup guard --agent codex` / `provon setup ingest --agent codex`                                             |
| Duplicate traces for one session      | Two targets report the same project                                    | Uninstall trace hooks and reinstall a single target; remove stale plugin files                                              |
