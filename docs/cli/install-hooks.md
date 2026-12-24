---
description: Reference for provon hook install, status, and uninstall — agents, fail mode, memory mode, trace selectors, the hidden invoke runtime, and troubleshooting.
updated: 2026-12-19
---

# Hook CLI

`provon hook` installs the Agent Hook product: one integration that evaluates a synchronous
pre-tool decision **and** captures session evidence. It is the command reference; the
end-to-end walkthrough, host event matrix, and decision semantics live in
[Agent hooks](../connect/agent-hooks.md).

```mermaid
sequenceDiagram
  participant U as You
  participant CLI as provon hook install
  participant H as Host config
  participant A as Agent
  participant R as hook invoke
  participant API as Provon API
  U->>CLI: install --agent claude-code --fail-mode closed
  CLI->>H: write guard + trace entries (baked key)
  A->>R: PreToolUse(tool call)
  R->>API: POST /v1/guard
  API-->>R: allow / deny / ask
  A->>R: PostToolUse / Stop / Compact
  R->>API: idempotent evidence batches
```

## Install in three steps

<Steps>
  <Step title="Have a project API key">
    `provon auth token set --api-key "$PROVON_API_KEY" --project "$PROVON_PROJECT_ID"`. Hook files
    bake a key, so a browser-only login is rejected with `hook.install.missing_project_api_key`.
  </Step>
  <Step title="Install for your agents">
    `provon hook install` for verified, connectable installations, `--agent claude-code` for one, or
    `--agent opencode,pi` (repeatable / comma-separated).
  </Step>
  <Step title="Verify and approve">
    Approve the hook when the host prompts, then run `provon hook status`.
  </Step>
</Steps>

Re-running is idempotent: Provon-owned entries are replaced; other tools' hooks are preserved.

## Targets and selection

| Agent id      | Host                                    |
| ------------- | --------------------------------------- |
| `claude-code` | Claude Code                             |
| `codex`       | Codex                                   |
| `cursor`      | Cursor                                  |
| `opencode`    | OpenCode                                |
| `pi`          | Pi                                      |
| `codebuddy`   | CodeBuddy                               |
| `droid`       | Factory Droid                           |
| `qwen`        | Qwen Code                               |
| `qoder`       | Qoder                                   |
| `antigravity` | Antigravity desktop app and CLI (`agy`) |
| `copilot`     | GitHub Copilot CLI                      |
| `omp`         | Oh-My-Pi (`omp`)                        |
| `hermes`      | Hermes Agent                            |
| `kimi`        | Kimi Code CLI                           |
| `zcode`       | ZCode                                   |
| `minimax`     | MiniMax Code (`mcode`)                  |
| `trae`        | TRAE / TRAE CN                          |
| `workbuddy`   | WorkBuddy                               |

Hermes and Kimi Code read user-level configuration only and are skipped for `--project-dir`.
ZCode workspace hooks require Trust inside ZCode, and MiniMax Code workspace hooks must be enabled per
project in MiniMax Code settings. TRAE also requires enabling hooks in TRAE settings.

Qoder, TRAE, and WorkBuddy have separate global directories for `international` and `cn` editions.
Provon chooses the only connectable edition, or uses the explicit configuration directory if set
(`$QODER_CONFIG_DIR`, `$TRAE_HOME`, or `$WORKBUDDY_CONFIG_DIR`). If multiple editions are connectable
and there is no override, use `--edition`. A directory left behind by an uninstalled edition cannot
be used as installation evidence. CodeBuddy CLI remains a separate agent; the Antigravity app and CLI
share [the same hook files](https://antigravity.google/docs/hooks).

| Flag                   | Effect                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `--agent <id>`         | Target agent; repeatable and comma-separated. Global installs still require a connectable installation.          |
| `--edition <id>`       | Select an exact global edition for one `--agent`. See `hook status` for edition IDs.                             |
| `--project-dir <path>` | Write project-level config. With explicit `--agent`, allows provisioning project hooks before installing a host. |

Skipped targets and their reasons appear in the `skipped` array and warnings.
`deepseek-harness` / `dsh` is rejected with
`hook.install.dsh_uses_plugin` — use `provon plugin install dsh` (see [DSH](../connect/dsh.md)).

## Decision and memory flags

| Flag            | Values           | Default  | Meaning                                                                                                                                                                                                                                              |
| --------------- | ---------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--fail-mode`   | `open`, `closed` | `open`   | `open` allows on API outage and records the failure; `closed` denies. Missing key and `401`/`403` always deny.                                                                                                                                       |
| `--memory-mode` | `off`, `inject`  | `inject` | `inject` bakes session-start baseline context plus per-prompt recall (Claude-style `UserPromptSubmit` / Cursor `beforeSubmitPrompt`) from the DB projection of the `MEMORY.md` loop; `off` registers no memory path and prunes a prior recall event. |

```bash
provon hook install --fail-mode closed --memory-mode inject
```

Memory injection is best-effort with a 4-second timeout and never affects guarding. Host matrix
and behavior: [Memory injection](../memory/injection.md).

## Evidence selectors

The evidence event set accepts these recording options (all repeatable where noted):

| Flag                                          | Default | Meaning                                              |
| --------------------------------------------- | ------- | ---------------------------------------------------- |
| `--mode <coding\|coding_write\|in_repo\|all>` | `all`   | Reporting mode.                                      |
| `--report-level <full\|summary>`              | `full`  | Detail level.                                        |
| `--disable <0\|1>`                            | `0`     | Install trace entries switched off.                  |
| `--append`                                    | off     | Add another reporting target instead of replacing.   |
| `--repo <slug>`                               | —       | Limit to this git repo (repeatable).                 |
| `--path <dir>`                                | —       | Limit to sessions under this directory (repeatable). |
| `--skill <name>` / `--skill-keyword <kw>`     | —       | Skill selectors (repeatable).                        |
| `--mcp <name>`                                | —       | MCP selector (repeatable).                           |
| `--keyword <kw>` / `--cli <name>`             | —       | Content / CLI-command selectors (repeatable).        |

## Status

`provon hook status` (add `--project-dir .` for project scope) returns `scope` (`global` or
`project`), `credential` (`projectId`, `apiUrl`, `projectApiKeyConfigured`), and `agents[]` with
`agent`, `target`, `presence` (`installed`, `config-only`, or `not-found`), and `connectable`. Agent
presence is independent of the `guard` / `trace` hook state and its `binding`. Global status also
includes `editions` and `selectedEdition`; the top-level hook state represents the selected edition
or, if nothing was selected, the sole edition with Provon hooks. Project status uses each agent's
workspace layout without edition selection. Status is read-only and works offline.
`provon plugin status dsh` reports DeepSeek Harness discovery and profile-specific state without
exposing the key.

## Runtime entry (hidden)

Every installed command invokes `provon hook invoke <source> <event>`; it is not a manual
product surface. It accepts `--mode`, `--report-level`, `--disable <0|1>`, and `--path <dir>`.
Decision events route to the guard; all other events feed the idempotent trace reconciler.

For a manual guard sanity check:

```bash
echo '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' \
  | PROVON_TRACE_DEBUG=1 PROVON_TRACE_SYNC=1 \
    provon hook invoke claude preToolUse
```

`PROVON_TRACE_SYNC=1` runs shipping in-process; `PROVON_TRACE_DEBUG=1` writes debug logs to
stderr.

## Uninstall

`provon hook uninstall` removes Provon-owned `guard` and `trace` entries together even if the agent
is no longer installed. Add `--agent codex` or `--project-dir .` to narrow the removal. If more than
one global edition contains Provon hooks, specify one with `--agent` and `--edition` instead of
letting the CLI guess. For dsh use `provon plugin uninstall dsh`.

## Troubleshooting

| Symptom / code                         | Cause                                             | Fix                                                                  |
| -------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| `hook.install.unknown_agent`           | Unsupported id                                    | Use one of the supported ids above; dsh uses the plugin.             |
| `hook.install.dsh_uses_plugin`         | Passed `deepseek-harness` to hooks                | `provon plugin install dsh`.                                         |
| `hook.install.missing_project_api_key` | Only a browser credential resolved                | `auth token set --api-key <key> --project <id>`, then reinstall.     |
| `MISSING_PROJECT_ID`                   | No project in flags, env, or profile              | `provon project use <id>` or `--project <id>`.                       |
| Target in `skipped`                    | Agent unavailable, incompatible, or ambiguous     | Check `provon hook status`; select an edition when needed.           |
| Installed but never denies             | No enabled Block rule or key lacks `guard:invoke` | Check **Rules → Guardrails**; use a default-capability key.          |
| Denies everything                      | Broad Block rule or `closed` during outage        | Set the rule to Log; check origin reachability from the agent shell. |
| Codex hooks stay pending trust         | Codex was running during install                  | Re-run `provon hook install --agent codex`.                          |
| Duplicate sessions                     | Two targets report the same project               | Uninstall one target; avoid stale plugin files.                      |

## Next

<CardGrid columns="3">
  <Card title="Agent hooks guide" icon="plug" href="../connect/agent-hooks.md" desc="Events, decision semantics, fail modes, and host support."/>
  <Card title="Authenticate" icon="key" href="./authentication.md" desc="Profiles, keys, and resolution order."/>
  <Card title="Memory injection" icon="database" href="../memory/injection.md" desc="Baseline + per-turn recall for Claude/Cursor, and the file-first DSH loop."/>
</CardGrid>
