# DeepSeek Harness plugin

`@provon/dsh` is Provon's native [cordis](https://deepseek-harness.github.io/deepseek-harness/develop/basic/)
bundle for DeepSeek Harness (dsh). It guards tool calls at `tools/pre-execute` and turns committed
`session/event` records into OTLP traces inside the running dsh process. It does not spawn the
`provon` CLI per event, and it does not depend on dsh transcript files.

Each turn is one trace. A guard decision is recorded on the `execute_tool` span it governed, not as
a separate trace; only profiles with tracing disabled fall back to a standalone guard span.

> [!TIP]
> This bundle is the only supported dsh integration. Install it with one command:
> `provon plugin install dsh` (it runs the official `dsh plugin add`, picks the profile, and writes
> the API key). If you installed the old generated CLI plugins, `provon plugin uninstall dsh`
> removes them together with the bundle so a call is not evaluated twice.

## Choose the dsh integration

| Path                        | What runs                                                        | Live traces             | Recommended                      |
| --------------------------- | ---------------------------------------------------------------- | ----------------------- | -------------------------------- |
| `@provon/dsh` plugin (this) | In-process cordis plugin: decisions + session-event trace        | Yes, one trace per turn | Yes, the only supported dsh path |
| Retired CLI-generated hooks | Removed; `provon plugin uninstall dsh` cleans leftover artifacts | No                      | No                               |

Only the bundle can deny a tool call with full conversation context and record complete turn,
model, and tool spans from dsh's own event log. Do not run retired generated hooks alongside the
bundle, or a call is evaluated twice.

## Prerequisites

- A Provon project and a project API key with `telemetry:ingest` and `guard:invoke`. The
  default project key includes both.
- DeepSeek Harness `0.2.x`. The bundle declares `engines.dsh` and is rejected by incompatible hosts.
- The plugin installed into the dsh profile you actually run (`web`, `desktop`, `headless`, …).

Project discovery uses `GET /v1/projects`, which requires `workspace:read`. A key without that
capability still guards and traces; set `projectId` if you want trace links, or use a default
project key.

## Install

The recommended path is the Provon CLI, which runs the official dsh plugin command, selects the
profile, and writes the project API key into the profile patch:

```bash
provon plugin install dsh
# Multiple dsh profiles exist? choose one explicitly:
provon plugin install dsh --profile web --api-key <project-key>
```

Then restart dsh and verify with `/provon`. Check state any time with `provon plugin status dsh`.

You can also install the published bundle into a profile manually:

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
| `otelOrigin`      | derived from `apiOrigin` | OTLP/HTTP trace origin; set it when the API and OTLP hosts differ.      |
| `apiKey`          | empty                    | Project API key. Prefer `apiKeyEnv` so the key stays out of the patch.  |
| `apiKeyEnv`       | `PROVON_API_KEY`         | Environment variable read when `apiKey` is empty.                       |
| `projectId`       | discovered               | Optional override when project discovery is unavailable.                |
| `mode`            | `protect`                | `protect` enforces deny decisions; `observe` records without blocking.  |
| `guardEnabled`    | `true`                   | Evaluate `tools/pre-execute` calls.                                     |
| `traceEnabled`    | `true`                   | Project dsh session events into traces.                                 |
| `traceContent`    | `full`                   | `full` includes message text and tool input/output; `summary` omits it. |
| `guardFailMode`   | `open`                   | Behavior when the decision API is unreachable in `protect` mode.        |
| `guardTimeoutMs`  | `8000`                   | Decision budget for protect and background observe evaluations.         |
| `flushIntervalMs` | `2000`                   | Batch and spool-drain interval.                                         |
| `spoolDir`        | `$DSH_HOME/provon/spool` | Local queue for batches that cannot reach Provon.                       |
| `workbenchUrl`    | `apiOrigin`              | Origin used by `/provon link`; set it for split-domain deployments.     |

Configuration changes apply through a plugin reload when the profile has live patch reload enabled;
otherwise restart dsh. A key set through `apiKeyEnv` is never written to the profile patch.

## Modes

| Mode      | Guard behavior                                                                                           | Trace |
| --------- | -------------------------------------------------------------------------------------------------------- | ----- |
| `observe` | Evaluates in the background and never blocks. Deny decisions are recorded as `would_block`.              | On    |
| `protect` | Waits for one decision. `deny` blocks the tool, `ask` opens the host confirmation flow, `allow` runs it. | On    |

`protect` blocks when the project's [guardrail policy](../guardrails/index.md) returns `deny`, and asks
when it returns `ask` — for example an action-authorization review that cannot confirm the user asked
for this exact call. Switch the relevant rule to **Enforce**; in **Audit** the API returns `allow` with
`would_block`.
Authorization failures (`401`/`403`) always deny in `protect`; network failures follow
`guardFailMode` (`open` allows, `closed` denies).

The decision budget applies to background observe evaluations too. Rules that call a checker model
(semantic policy, action authorization) need more than 3s: the decision route allows a 7s review, so
raise `guardTimeoutMs` (default 8s) if you lower it, otherwise the review is aborted and reported as a
guard error.

## What gets recorded

Each dsh turn becomes one trace. The conversation id is the dsh session id, so later turns of the
same session group together. Subagent sessions reuse their parent's conversation id and carry their
own `gen_ai.agent.id` / `gen_ai.agent.name`, so a delegated run stays in the same conversation.

| Span                    | Built from                                | Evidence                                               |
| ----------------------- | ----------------------------------------- | ------------------------------------------------------ |
| `deepseek-harness turn` | `turn/start` → `turn/end`                 | Operation `invoke_agent`, end reason, user goal, model |
| `chat`                  | `assistant/message` / `assistant/attempt` | Model, token usage, visible output, failed attempts    |
| `execute_tool …`        | `tool/call` → `tool/result`               | Tool name, arguments, result, error, parent chat span  |

A guard decision is attached to the `execute_tool` span it governed: `provon.guard.decision`,
`mode`, `rule`, `action`, `matched`, `would_block`, `failed`, plus a `provon.guard.match` event when a
rule matches. A standalone `provon.guard.tool_call` span is emitted only when tracing is disabled, or
when the guard runs outside any turn.

The turn root also records the sandbox and approval posture (`provon.permission.preset`,
`provon.sandbox.mode`, `provon.approval.policy`), the real user goal (synthetic dsh context such as
AGENTS.md and skill catalogs is excluded), and `provon.conversation.completion_contract=either`.
Tool spans carry `provon.approval.*` and `provon.job.*` evidence when dsh asked the human or started a
background job. `chat` spans keep private reasoning in `provon.dsh.reasoning`; `gen_ai.output.messages`
contains only visible text. A non-zero bash `exit code: N` marks the tool span as an error with
`provon.tool.exit_code`.

Trace ids are derived from the dsh session and turn, so re-processing the same turn does not create a
new trace. A tool call that never produces a result is closed as `tool_result_missing` when the turn
ends.

`traceContent: full` uploads model messages and tool input/output. Use `summary` when source code or
tool payloads must stay out of Provon; the span structure, model, usage, tool name, status, and
structured error types remain. Reasoning, tool contents and error messages are omitted in summary, so
structured failure repetition still works but argument-, content-, and claim-based diagnosis has less
evidence.

Batches flush at turn boundaries and on `flushIntervalMs`. A turn larger than 64 spans is split into
64-span uploads. A failed upload is written to `spoolDir` with user-only permissions and retried on
the next interval or plugin start. The queue keeps at most 100 batches, dropping the oldest first; a
corrupt spool file is discarded so it cannot block the remaining queue.

## Commands

When the profile has the dsh command registry, `/provon` reports connection state, mode, the latest
decision, and the current session link:

```text
Provon · observing
Endpoint: https://api.provon.dev
Project: Demo (proj_…)
Trace: on (full) · Guard: on (fail open)
Last: deny bash · provon.guard.secret-leak (12s ago)
Session: https://…/projects/demo/traces/…
```

- `/provon` or `/provon status` — connection and protection status.
- `/provon link` — Workbench link for the current session's latest trace; the link is omitted when
  project discovery is unavailable and `projectId` is not set.

The command is optional; headless or custom profiles without the command service still guard and
trace.

## Verify

1. Set the key, then run `/provon` in dsh. It should report `observing` (or `protecting`) and the
   project name.
2. Run a turn. Within one flush interval, a new trace appears in **Traces** with a root span, a
   `chat` span, and `execute_tool` spans for tool calls. The turn root should show
   `completion_contract=either`, and the goal should be the human prompt without injected context.
3. Set a rule to **Enforce**, switch the plugin to `protect`, and run a tool call that matches it.
   The agent should report a Provon denial; the governed `execute_tool` span should carry
   `provon.guard.decision=deny`, the rule id, and a `provon.guard.match` event.
4. Switch back to `observe` and repeat. The tool should run, and the same span should show
   `wouldBlock` without a separate guard trace.

## Migrating from the retired CLI hooks

Earlier releases generated `provon-guard-plugin.mjs` / `provon-trace-plugin.mjs` under `$DSH_HOME`
and patched each profile. That path is retired: it reviewed calls without dsh conversation context,
used a different conversation identity than the bundle, and could not record session traces.

Remove the retired components and the bundle with one command (it runs `dsh plugin remove` and
clears both legacy generated files and patch rows):

```bash
provon plugin uninstall dsh
# or for a specific profile
provon plugin uninstall dsh --profile web
```

Then install the plugin above and restart dsh. Do not keep the generated plugins alongside the
plugin, or every tool call is evaluated and recorded twice.

## Remove

```bash
provon plugin uninstall dsh --profile web
# or directly
dsh plugin --profile web remove @provon/dsh
```

The CLI command removes the dependency and its bundle layer from the profile and cleans legacy
CLI-generated artifacts. The manual `dsh plugin remove` leaves legacy files untouched.

## Troubleshooting

| Symptom                              | Likely cause                                                                   | Fix                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Plugin is absent from Settings       | Bundle not installed in this profile, or no restart after install              | Check `dsh --profile <name> --dump-config` for `# == @provon/dsh`; reinstall and restart                                                |
| `/provon` says not connected         | No key in `apiKey`, and `apiKeyEnv` is empty                                   | Set the secret field, or export the env var before starting dsh                                                                         |
| Probe shows `workspace:read` warning | Key lacks project discovery                                                    | Guard and trace still work; set `projectId` for a stable link, or use a default project key                                             |
| No trace appears                     | `traceEnabled` is off, key lacks `telemetry:ingest`, or the turn is still open | Check `/provon`; a trace is written when the turn ends, so a long turn appears after it finishes; inspect `spoolDir` for queued batches |
| No guard decision appears            | `guardEnabled` is off, key lacks `guard:invoke`, or policy is Audit            | Enable tracing and guard; use a default key; open the governed `execute_tool` span, not a separate guard trace                          |
| Session link is missing or 404       | Project discovery failed, or the Workbench is on a different origin            | Set `projectId`; set `workbenchUrl` for split-domain deployments                                                                        |
| Traces never leave the spool         | API and OTLP are split domains, or the API key was revoked                     | Set `otelOrigin`; check `/provon` for the invalid-key state                                                                             |
| Every tool is denied                 | `protect` with a broad enforced rule, or `guardFailMode: closed`               | Review **Rules → Guardrails**; use `observe` or `open` while diagnosing                                                                 |
| Duplicate decisions or spans         | Retired generated dsh hooks still installed                                    | Run `provon plugin uninstall dsh`; keep only the plugin                                                                                 |
| Guard adds noticeable latency        | Decision round-trip exceeds the budget                                         | Move Provon closer to dsh, keep `guardTimeoutMs` within the network budget, or run `observe`; use at least 6000 for semantic rules      |

Rotate a leaked project key in **API keys**, then update the plugin secret or environment variable.
The plugin never logs the key.
