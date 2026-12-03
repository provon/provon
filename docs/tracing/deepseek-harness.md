# DeepSeek Harness plugin

`@provon/dsh` is Provon's native [cordis](https://deepseek-harness.github.io/deepseek-harness/develop/basic/)
bundle for DeepSeek Harness (dsh). It guards tool calls at `tools/pre-execute` and turns committed
`session/event` records into OTLP traces inside the running dsh process. It does not spawn the
`provon` CLI per event, and it does not depend on dsh transcript files.

> [!TIP]
> Use this plugin instead of `provon setup guard --agent deepseek-harness` and
> `provon setup ingest --agent deepseek-harness` for dsh. The generated CLI hooks remain available,
> but they are guard-only for live capture and must not run alongside the plugin.

## Choose the dsh integration

| Path                        | What runs                                             | Live traces                        | Recommended                |
| --------------------------- | ----------------------------------------------------- | ---------------------------------- | -------------------------- |
| `@provon/dsh` bundle (this) | In-process cordis plugin: guard + session-event trace | Yes, one trace per turn            | Yes                        |
| `provon setup` hooks        | Generated `.mjs` plugins that call the `provon` CLI   | No; dsh is guard-only in this path | Only for existing installs |

Both paths can deny a tool call. Only the bundle records complete turn, model, and tool spans from
dsh's own event log.

## Prerequisites

- A Provon project and a project API key with `telemetry:ingest` and `guardrails:evaluate`. The
  default project key includes both.
- DeepSeek Harness `0.2.x`. The bundle declares `engines.dsh` and is rejected by incompatible hosts.
- The plugin installed into the dsh profile you actually run (`web`, `desktop`, `headless`, …).

Project discovery uses `GET /v1/projects`, which requires `workspace:read`. A key without that
capability still guards and traces; set `projectId` if you want trace links, or use a default
project key.

## Install

Install the published bundle into a profile:

```bash
dsh plugin --profile web add @provon/dsh
```

Until the package is published, use the checkout form below.

From a Provon checkout, build first and install the linked package:

```bash
pnpm --filter @provon/dsh build
dsh plugin --profile web add /path/to/provon/dsh
```

Confirm the bundle layer is present:

```bash
dsh --profile web --dump-config
```

The output should contain a `# == @provon/dsh` section with a `provon` row. Restart dsh after the
first install.

## Configure

Open **Settings → Plugins → Provon**. DSH generates the form from the plugin Config schema.

| Setting           | Default                  | Purpose                                                                 |
| ----------------- | ------------------------ | ----------------------------------------------------------------------- |
| `apiOrigin`       | `https://api.provon.dev` | Provon API and Workbench origin.                                        |
| `apiKey`          | empty                    | Project API key. Prefer `apiKeyEnv` so the key stays out of the patch.  |
| `apiKeyEnv`       | `PROVON_API_KEY`         | Environment variable read when `apiKey` is empty.                       |
| `projectId`       | discovered               | Optional override when project discovery is unavailable.                |
| `mode`            | `observe`                | `observe` records; `protect` enforces deny decisions.                   |
| `guardEnabled`    | `true`                   | Evaluate `tools/pre-execute` calls.                                     |
| `traceEnabled`    | `true`                   | Project dsh session events into traces.                                 |
| `traceContent`    | `full`                   | `full` includes message text and tool input/output; `summary` omits it. |
| `guardFailMode`   | `open`                   | Behavior when the decision API is unreachable in `protect` mode.        |
| `guardTimeoutMs`  | `3000`                   | Synchronous decision budget in `protect` mode.                          |
| `flushIntervalMs` | `2000`                   | Batch and spool-drain interval.                                         |
| `spoolDir`        | `$DSH_HOME/provon/spool` | Local queue for batches that cannot reach Provon.                       |
| `workbenchUrl`    | `apiOrigin`              | Origin used by `/provon link`.                                          |

Configuration changes apply through a plugin reload when the profile has live patch reload enabled;
otherwise restart dsh. A key set through `apiKeyEnv` is never written to the profile patch.

## Modes

| Mode      | Guard behavior                                                                                           | Trace |
| --------- | -------------------------------------------------------------------------------------------------------- | ----- |
| `observe` | Evaluates in the background and never blocks. Deny decisions are recorded as `wouldBlock`.               | On    |
| `protect` | Waits for one decision. A `deny` response blocks the tool before it runs; other responses call `next()`. | On    |

`protect` only blocks when the project's [guardrail policy](../guardrails/index.md) returns `deny`.
Switch the relevant rule to **Enforce**; in **Audit** the API returns `allow` with `wouldBlock`.
Authorization failures (`401`/`403`) always deny in `protect`; network failures follow
`guardFailMode` (`open` allows, `closed` denies).

## What gets recorded

Each dsh turn becomes one trace. The conversation id is the dsh session id, so later turns of the
same session group together.

| Span                     | Built from                                | Evidence                                                    |
| ------------------------ | ----------------------------------------- | ----------------------------------------------------------- |
| `deepseek-harness turn`  | `turn/start` → `turn/end`                 | Operation `invoke_agent`, end reason, user goal, model      |
| `chat`                   | `assistant/message` / `assistant/attempt` | Model, token usage, assistant output, failed attempts       |
| `execute_tool …`         | `tool/call` → `tool/result`               | Tool name, arguments, result, error, parent chat span       |
| `provon.guard.tool_call` | Synchronous guard decision                | Decision, mode, rule, action, matched and would-block flags |

Trace ids are derived from the dsh session and turn, so re-processing the same turn does not create a
new trace. A tool call that never produces a result is closed as `tool_result_missing` when the turn
ends.

`traceContent: full` uploads model messages and tool input/output. Use `summary` when source code or
tool payloads must stay out of Provon; the span structure, model, usage, tool name, and errors remain.

Batches flush at turn boundaries and on `flushIntervalMs`. A failed upload is written to `spoolDir`
with user-only permissions and retried on the next interval or plugin start. The queue keeps at most
100 batches, dropping the oldest first.

## Model calls

The plugin does not change dsh's model provider. To route model calls through Provon and apply
model-boundary guardrails, configure the Gateway for dsh separately:

```bash
provon setup gateway --agent deepseek-harness
```

The Gateway records model attempts; the plugin records the dsh turn and tool activity. Both can run
together and keep separate trace identities.

## Commands

When the profile has the dsh command registry, `/provon` reports connection state, mode, the latest
decision, and the current session link:

```text
Provon · observing
Endpoint: https://api.provon.dev
Project: Demo (proj_…)
Trace: on (full) · Guard: on (fail open)
Last: deny Bash · secret-access (12s ago)
Session: https://…/projects/demo/traces/…
```

- `/provon` or `/provon status` — connection and protection status.
- `/provon link` — Workbench link for the current session's latest trace.

The command is optional; headless or custom profiles without the command service still guard and
trace.

## Verify

1. Set the key, then run `/provon` in dsh. It should report `observing` (or `protecting`) and the
   project name.
2. Run a turn. Within one flush interval, a new trace appears in **Traces** with a root span, a
   `chat` span, and `execute_tool` spans for tool calls.
3. Set a rule to **Enforce**, switch the plugin to `protect`, and run a tool call that matches it.
   The agent should report a Provon denial, and a `provon.guard.tool_call` span should record the
   rule and reason.
4. Switch back to `observe` and repeat. The tool should run, and the decision span should show
   `wouldBlock`.

## Legacy CLI hooks

`provon setup guard` / `provon setup ingest` with `--agent deepseek-harness` write generated plugins
under `$DSH_HOME` and patch each profile. Do not run them with the bundle.

Remove the generated components before installing the bundle:

```bash
provon setup guard --uninstall --agent deepseek-harness
provon setup ingest --uninstall --agent deepseek-harness
```

The CLI path is still useful for existing installations, but its trace handler does not read dsh's
session log; see [Agent hooks](./agent-hooks.md).

## Remove

```bash
dsh plugin --profile web remove @provon/dsh
```

This removes the dependency and its bundle layer from that profile. Other profile files and legacy
CLI hooks are untouched.

## Troubleshooting

| Symptom                              | Likely cause                                                               | Fix                                                                                          |
| ------------------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Plugin is absent from Settings       | Bundle not installed in this profile, or no restart after install          | Check `dsh --profile <name> --dump-config` for `# == @provon/dsh`; reinstall and restart     |
| `/provon` says not connected         | No key in `apiKey`, and `apiKeyEnv` is empty                               | Set the secret field, or export the env var before starting dsh                              |
| Probe shows `workspace:read` warning | Key lacks project discovery                                                | Guard and trace still work; set `projectId` for a stable link, or use a default project key  |
| No trace appears                     | `traceEnabled` is off, key lacks `telemetry:ingest`, or the turn is open   | Check `/provon`; let the turn finish; inspect `spoolDir` for queued batches                  |
| No guard decision appears            | `guardEnabled` is off, key lacks `guardrails:evaluate`, or policy is Audit | Enable tracing and guard; use a default key; switch the rule to Enforce                      |
| Every tool is denied                 | `protect` with a broad enforced rule, or `guardFailMode: closed`           | Review **Guardrails**; use `observe` or `open` while diagnosing                              |
| Duplicate decisions or spans         | Legacy generated dsh hooks still installed                                 | Uninstall the CLI guard/ingest components for `deepseek-harness`; keep only the bundle       |
| Guard adds noticeable latency        | Decision round-trip exceeds the budget                                     | Move Provon closer to dsh, keep `guardTimeoutMs` within the network budget, or run `observe` |

Rotate a leaked project key in **API keys**, then update the plugin secret or environment variable.
The plugin never logs the key.
