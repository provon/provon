---
description: Install and configure the @provon/dsh cordis plugin for DeepSeek Harness — in-process tool guard decisions, one trace per turn, modes, memory, and troubleshooting.
updated: 2026-12-19
---

# DeepSeek Harness plugin

`@provon/dsh` is Provon's native [cordis](https://deepseek-harness.github.io/deepseek-harness/develop/basic/) bundle for DeepSeek Harness (dsh). It guards `tools/pre-execute` in process and turns committed `session/event` records into OTLP traces — no per-event `provon` CLI spawn and no dependence on dsh transcript files.

```mermaid
sequenceDiagram
  participant D as dsh turn
  participant P as @provon/dsh
  participant A as Provon API
  D->>P: tools/pre-execute
  P->>A: POST /v1/guard
  A-->>P: allow / deny / ask
  P-->>D: block or confirm
  D->>P: session/event records
  P->>A: OTLP spans (one trace per turn)
```

Each turn is one trace; the decision is recorded on the governed `execute_tool` span. Only profiles with tracing disabled fall back to a standalone guard span.

> [!TIP]
> This bundle is the only supported dsh integration. `provon plugin install dsh` runs the official `dsh plugin add`, picks the profile, and writes the key. Old generated CLI plugins are removed with `provon plugin uninstall dsh` so a call is never evaluated twice.

## Choose the integration

| Path                        | Runs                                               | Live traces         | Status              |
| --------------------------- | -------------------------------------------------- | ------------------- | ------------------- |
| `@provon/dsh` plugin        | In-process cordis: decisions + session-event trace | Yes, one trace/turn | Only supported path |
| Retired CLI-generated hooks | Removed; uninstall cleans artifacts                | No                  | Do not use          |

Only the bundle can deny with full conversation context and record complete turn, model, and tool spans from dsh's event log. Never run retired hooks alongside it.

## Prerequisites

- Project key with `telemetry:ingest` and `guard:invoke` (default key includes both).
- DeepSeek Harness `0.2.x`; the bundle declares `engines.dsh` (`>=0.2.0 <0.3.0`) and is rejected by incompatible hosts.
- Install into the profile you actually run (`web`, `desktop`, `headless`, …).
- Project discovery uses `GET /v1/projects` and needs `workspace:read`. A key without it still guards and traces; set `projectId` for trace links or use a default key.

## Install

```bash
provon plugin install dsh
# Multiple profiles? choose explicitly and pass the key:
provon plugin install dsh --dsh-profile web --api-key <project-key>
```

Install flags: `--dsh-profile <name>`, `--api-key <key>`, `--api-origin <url>`, `--mode <protect|observe>` (default `protect`), `--fail-mode <open|closed>`, `--memory-mode <off|inject>` (default `inject`). The resolved project (`--project`, `PROVON_PROJECT_ID`, or the active profile) is written as `projectId` so trace links and the desktop connection binding do not depend on discovery. Restart dsh, verify with `/provon`, and inspect state with `provon plugin status dsh`, which reports detection plus per-profile bundle, key, project, and config paths.

Manual / checkout installs:

```bash
dsh plugin --profile web add @provon/dsh
pnpm --filter @provon/dsh build                 # from a Provon checkout
dsh plugin --profile web add /path/to/provon/dsh
dsh --profile web --dump-config                 # expect a '# == @provon/dsh' section
```

The dump should contain a `# == @provon/dsh` section with a `provon` row. Restart after the first install.

## Configure

Open **Settings → Plugins → Provon**; the form is generated from the plugin Config schema. Changes apply on plugin reload when live patch reload is enabled, otherwise restart dsh. A key from `apiKeyEnv` is never written to the patch.

| Setting           | Default                  | Purpose                                                                                                                                                               |
| ----------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiOrigin`       | `https://api.provon.dev` | Provon API and Workbench origin.                                                                                                                                      |
| `otelOrigin`      | derived from `apiOrigin` | OTLP/HTTP origin; set when API and OTLP hosts differ.                                                                                                                 |
| `apiKey`          | empty                    | Project key; prefer `apiKeyEnv` to keep it out of the patch.                                                                                                          |
| `apiKeyEnv`       | `PROVON_API_KEY`         | Env var read when `apiKey` is empty.                                                                                                                                  |
| `projectId`       | discovered               | Override when discovery is unavailable.                                                                                                                               |
| `mode`            | `protect`                | `protect` enforces deny; `observe` records without blocking.                                                                                                          |
| `guardEnabled`    | `true`                   | Evaluate `tools/pre-execute` calls.                                                                                                                                   |
| `traceEnabled`    | `true`                   | Project dsh session events into traces.                                                                                                                               |
| `traceContent`    | `full`                   | `full` includes message text and tool I/O; `summary` omits it.                                                                                                        |
| `guardFailMode`   | `open`                   | API unreachable in `protect` mode: `open` allows, `closed` denies.                                                                                                    |
| `guardTimeoutMs`  | `8000`                   | Decision budget for protect and background observe evaluations.                                                                                                       |
| `flushIntervalMs` | `2000`                   | Batch and spool-drain interval.                                                                                                                                       |
| `spoolDir`        | `$DSH_HOME/provon/spool` | Local queue for undeliverable batches.                                                                                                                                |
| `workbenchUrl`    | `apiOrigin`              | Origin used by `/provon link`; set for split domains.                                                                                                                 |
| `memoryMode`      | `inject`                 | `off` · `inject`. `inject` loads the workspace `MEMORY.md` baseline, runs per-turn recall, and reconciles it with the project store; `off` disables memory injection. |
| `memoryFile`      | `MEMORY.md`              | Memory document path; relative to the session workspace or absolute.                                                                                                  |

Memory delivery has two layers. A stable `MEMORY.md` baseline is frozen after a bounded file↔DB sync on the first `agent/pre-step` (the local file is injected even if the remote is slow), and a lean query-ranked recall block is recomputed locally on each turn from the full entry set, excluding baseline entries. Use `/provon remember [kind] <statement>` to add an entry, `/provon memories` to list numbered entries, `/provon forget <n>` to remove one locally, and `/provon forget <n> --global` to delete the shared project row with a server tombstone (it cannot be revived by sync or extraction). `/provon status` shows the last sync result. See [Memory injection](../memory/injection.md).

## Modes and decision budget

| Mode      | Guard behavior                                                                               | Trace |
| --------- | -------------------------------------------------------------------------------------------- | ----- |
| `observe` | Evaluates in background, never blocks; denies recorded as `would_block`.                     | On    |
| `protect` | Waits for one decision; `deny` blocks, `ask` opens the host confirmation flow, `allow` runs. | On    |

`protect` denies on the project [guardrail policy](../guardrails/index.md) `deny` and asks on `ask` (for example action authorization that cannot confirm the user requested this exact call). Rules must be **Enforce**; in **Audit** the API returns `allow` with `would_block`. `401`/`403` always deny in `protect`; network failures follow `guardFailMode`.

The budget covers background observe too. Checker-model rules (semantic policy, action authorization) need more than 3s; the decision route allows a 7s review. Keep `guardTimeoutMs` at or above the review time (at least `6000` for semantic rules) or the review aborts and is reported as a guard error.

## What gets recorded

The conversation id is the dsh session id, so turns group together. Subagent sessions reuse the parent conversation id and carry their own `gen_ai.agent.id` / `gen_ai.agent.name`. Trace ids derive from session + turn, so reprocessing a turn creates no new trace; a tool call with no result is closed as `tool_result_missing` at turn end.

| Span                    | Built from                                | Evidence                                              |
| ----------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `deepseek-harness turn` | `turn/start` → `turn/end`                 | `invoke_agent`, end reason, user goal, model          |
| `chat`                  | `assistant/message` / `assistant/attempt` | Model, token usage, visible output, failed attempts   |
| `execute_tool …`        | `tool/call` → `tool/result`               | Tool name, arguments, result, error, parent chat span |

Guard evidence on the governed `execute_tool` span: `provon.guard.decision`, `mode`, `rule`, `action`, `matched`, `would_block`, `failed`, plus a `provon.guard.match` event on a match. A standalone `provon.guard.tool_call` span appears only with tracing disabled or when the guard runs outside a turn.

- Turn root: `provon.permission.preset`, `provon.sandbox.mode`, `provon.approval.policy`; the real user goal (synthetic AGENTS.md/skill-catalog context excluded); `provon.conversation.completion_contract=either`.
- Tool spans carry `provon.approval.*` and `provon.job.*` when dsh asked the human or started a background job.
- `chat` spans keep private reasoning in `provon.dsh.reasoning`; `gen_ai.output.messages` holds visible text only. A non-zero bash `exit code: N` marks the tool span an error with `provon.tool.exit_code`.
- `traceContent: summary` omits reasoning, tool contents, and error messages (span structure, model, usage, tool name, status, structured error types remain), so content/claim-based diagnosis loses evidence while failure repetition still works.

Batches flush at turn boundaries and every `flushIntervalMs`; a turn over 64 spans splits into 64-span uploads. Failed uploads write to `spoolDir` with user-only permissions and retry next interval or startup. The queue keeps at most 100 batches (oldest dropped first); a corrupt spool file is discarded.

## Commands

With the dsh command registry, `/provon` reports state, mode, latest decision, and session link:

```text
Provon · observing
Endpoint: https://api.provon.dev
Project: Demo (proj_…)
Trace: on (full) · Guard: on (fail open)
Last: deny bash · provon.guard.secret-leak (12s ago)
Session: https://…/projects/demo/sessions/…
```

- `/provon` or `/provon status` — connection and protection status.
- `/provon link` — Workbench link for the latest session; omitted when discovery fails and `projectId` is unset.

The command is optional; headless/custom profiles without the command service still guard and trace.

## Verify

<Steps>
  <Step title="Check connection">
    Set the key, run `/provon` in dsh; it should report `observing` or `protecting` and the project name.
  </Step>
  <Step title="Run a turn">
    Within one flush interval a trace appears with a root span, a `chat` span, and `execute_tool` spans. The root shows `completion_contract=either` and the human prompt as goal.
  </Step>
  <Step title="Test protection">
    Set a rule to **Enforce**, use `protect`, and run a matching call: the agent reports a Provon denial and the governed span carries `provon.guard.decision=deny`, the rule id, and a `provon.guard.match` event.
  </Step>
  <Step title="Compare observe">
    Switch to `observe` and repeat: the tool runs and the span shows `wouldBlock` with no separate guard trace.
  </Step>
</Steps>

## Migrate from retired CLI hooks and remove

Earlier releases wrote `provon-guard-plugin.mjs` / `provon-trace-plugin.mjs` under `$DSH_HOME` and patched profiles; that path reviewed calls without dsh context, used a different conversation identity, and could not record session traces. The retired artifacts are no longer removed automatically, so delete them by hand (default `$DSH_HOME` is `~/.dsh`):

```bash
rm -f "$DSH_HOME/provon-guard-plugin.mjs" "$DSH_HOME/provon-trace-plugin.mjs"
```

Then remove the `provon-guard-hooks` / `provon-trace-hooks` rows (and their `# >>> provon-* hooks >>>` marker blocks) from every `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, and remove the current bundle with:

```bash
provon plugin uninstall dsh            # removes the @provon/dsh dependency for the sole profile
provon plugin uninstall dsh --dsh-profile web
dsh plugin --profile web remove @provon/dsh   # manual dsh CLI removal
```

Then install the bundle above and restart dsh.

## Troubleshooting

| Symptom                      | Cause                                                         | Fix                                                                                                      |
| ---------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Plugin absent from Settings  | Not in this profile or no restart                             | Check `dsh --profile <name> --dump-config` for `# == @provon/dsh`; reinstall and restart.                |
| `/provon` says not connected | No `apiKey` and empty `apiKeyEnv`                             | Set the secret or export the env var before starting dsh.                                                |
| `workspace:read` warning     | Key lacks project discovery                                   | Guard/trace still work; set `projectId` or use a default key.                                            |
| No trace appears             | `traceEnabled` off, no `telemetry:ingest`, or turn still open | Check `/provon`; traces write at turn end; inspect `spoolDir`.                                           |
| No guard decision            | `guardEnabled` off, no `guard:invoke`, or Audit rule          | Use a default key; inspect the governed `execute_tool` span.                                             |
| Session link missing/404     | Discovery failed or Workbench on another origin               | Set `projectId`; set `workbenchUrl` for split domains.                                                   |
| Traces stay in spool         | Split API/OTLP domains or revoked key                         | Set `otelOrigin`; check `/provon` invalid-key state.                                                     |
| Every tool denied            | Broad enforced rule or `guardFailMode: closed`                | Review **Rules → Guardrails**; use `observe`/`open` while diagnosing.                                    |
| Duplicate decisions/spans    | Retired generated hooks remain                                | Delete the legacy `provon-*-plugin.mjs` files and patch rows described in Migrate; keep only the bundle. |
| Guard adds latency           | Round-trip exceeds budget                                     | Move Provon closer; keep `guardTimeoutMs` within network budget (≥6000 semantic); or use `observe`.      |

Rotate a leaked key in **API keys**, then update the plugin secret or env var. The plugin never logs the key.

## Next

<CardGrid columns="3">
  <Card title="Memory injection" icon="database" href="../memory/injection.md" desc="Inject the workspace MEMORY.md snapshot into dsh sessions with file↔DB sync."/>
  <Card title="SDK overview" icon="plug" href="./sdks.md" desc="Typed TypeScript, Python, and Go clients for guard decisions."/>
  <Card title="Agent hooks" icon="terminal" href="./agent-hooks.md" desc="Hooks for Claude Code, Codex, Cursor, and more."/>
</CardGrid>
