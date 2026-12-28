---
description: The Provon command line at a glance — authenticate, pick a project, install hooks, query traces, check locally, and review Findings with JSON output.
updated: 2026-12-27
---

# Provon CLI

The `provon` CLI is the scriptable form of the Provon Workbench: setup and automation around
projects, traces, local check, Findings, and agent hooks. Every command prints one JSON
envelope, so it fits CI, scripts, and coding agents.

```mermaid
flowchart LR
  A["Authenticate & choose project"] --> Auth["auth · config · project"]
  B["Connect a coding agent"] --> Hook["hook · plugin"]
  C["Investigate evidence"] --> Data["traces · check"]
  D["Resolve & operate"] --> Ops["findings · api-keys · workspace · connectors · doctor"]
  Auth --> Data
  Hook --> Data
  Data --> Ops
```

## First successful run

<Steps>
  <Step title="Authenticate">
    `provon auth login` for a browser session, or
    `provon auth token set --api-key "$PROVON_API_KEY" --project "$PROVON_PROJECT_ID"` for CI and hooks.
  </Step>
  <Step title="Select a project">
    `provon workspace projects list`, then `provon project use <project-id>`.
  </Step>
  <Step title="Verify and query">
    `provon doctor` checks auth, API, project, and hooks; then `provon traces list --range 1h`.
  </Step>
</Steps>

`provon auth status` shows the resolved credential and project.

## Commands by task

| Task                                              | Commands                                        | Guide                                               |
| ------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------- |
| Sign in, store a key, manage profiles and origins | `auth`, `config`                                | [Authentication](./authentication.md)               |
| Choose the active project                         | `project`                                       | [Authentication](./authentication.md)               |
| Organizations, projects, members, invites         | `workspace organizations`, `workspace projects` | [Workspace](./workspace.md)                         |
| Create keys and usage policies                    | `api-keys`                                      | [API keys](./api-keys.md)                           |
| Install / inspect / remove agent hooks            | `hook install`, `hook status`, `hook uninstall` | [Hook CLI](./install-hooks.md)                      |
| Install the DeepSeek Harness plugin               | `plugin install dsh`                            | [DSH plugin](../connect/dsh.md)                     |
| Run project tasks with a connected agent          | `runner`                                        | [Task runner](#task-runner)                         |
| Search, inspect, summarize, export traces         | `traces`                                        | [Traces](./traces.md)                               |
| Check a local file, bundle, or transcript         | `check`                                         | [Check](./check.md)                                 |
| Review Findings, hand off work items, runs, rules | `findings`                                      | [Findings](./findings.md)                           |
| Plan or apply memory reconciliation               | `memory reconcile`                              | [Memory API](../api/memories.md#reconcile-memories) |
| Configure tracker and model connectors            | `connectors`                                    | [Connectors](./connectors.md)                       |
| Check auth, API, project, and hooks               | `doctor`                                        | [Environment check](#environment-check)             |

> [!NOTE]
> There is no standalone `ingest` or `sync` command. Evidence upload runs inside the hidden
> `provon hook invoke <source> <event>` runtime entry; external work-item sync is
> `provon findings work-items sync`.

## Task runner

A task runner claims Workbench tasks, launches a coding agent installed on the machine, and
reports the result back to the task. The agent works in the source folders the project binds to
the runner's computer; the primary folder is its working directory.

See [Tasks](../tasks/index.md) for dispatch, recovery, and review in Workbench.

On the machine that will run the tasks, connect the agent you want to use to the project (from
the Workbench **Agents** panel, `provon hook install --agent <id>`, or `provon plugin install dsh`),
sign in with `provon auth login`, then run `provon runner start`. The runner registers the
installed agents connected to the profile's project. In the Workbench, a project admin adds the
source folders for that computer under **Tasks**. Folders must exist on the runner's computer;
if the primary folder is a Git work tree, the runner also reports the changed files.

| Command                 | Purpose                                                        |
| ----------------------- | -------------------------------------------------------------- |
| `provon runner start`   | Start the runner in the background.                            |
| `provon runner run`     | Run in the foreground, for example under a process supervisor. |
| `provon runner status`  | Check the local process, registered agents, and active tasks.  |
| `provon runner logs -f` | Follow the runner log.                                         |
| `provon runner stop`    | Stop the runner.                                               |

Use `--profile <name>` to select which CLI profile to serve and `--agents <list>` to limit
which connected agents it serves. A project API key used by the runner needs `tasks:run`.

## Global options

Available on every command (place before or after the subcommand):

| Option             | Env var             | Meaning                              |
| ------------------ | ------------------- | ------------------------------------ |
| `--api-key <key>`  | `PROVON_API_KEY`    | Project API key override             |
| `--project <id>`   | `PROVON_PROJECT_ID` | Project id for project-scoped routes |
| `--profile <name>` | `PROVON_PROFILE`    | Local auth profile to use            |
| `-v`, `--version`  | —                   | Print the CLI version                |

Resolution order for credential, origin, and project is **flag → environment → active profile →
built-in default**. See [Authentication](./authentication.md#resolution-order).

## Output contract

Success envelopes are `{ "ok": true, "data": …, "warnings": [], "nextActions": [] }`; failures
write `{ "ok": false, "error": { "code", "message", "retryable", "details" } }` to stderr with a
non-zero exit code. Branch on `ok` and the exit status; do not parse messages.

## Environment check

`provon doctor` reports the API origin and reachability, credential type, selected project and
access role, installed hook status per agent, and whether installed launchers start under a
minimal PATH. It exits non-zero with `doctor.api_unreachable` when the API cannot be reached.

## Troubleshooting

| Symptom / code             | Cause                                                          | Fix                                                           |
| -------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------- |
| `auth.missing_credential`  | No key or profile credential                                   | `provon auth login` or `provon auth token set`                |
| `auth.session_required`    | Project key on a browser-session route                         | `provon auth login`                                           |
| `MISSING_PROJECT_ID`       | No project resolved                                            | `provon project use <id>` or `--project <id>`                 |
| `auth.login_timeout`       | Browser authorization exceeded `--timeout-ms` (default 120000) | Re-run with a larger timeout or `--no-open`                   |
| `doctor.api_unreachable`   | Wrong origin or network block                                  | `provon config set api-url <origin>`; check connectivity      |
| `401` / `403` on a command | Key lacks the required capability                              | Create a key with the capability in [API keys](./api-keys.md) |

## Next

<CardGrid columns="3">
  <Card title="Install hooks" icon="terminal" href="./install-hooks.md" desc="Put synchronous decisions and evidence capture into your coding agent."/>
  <Card title="Authenticate" icon="key" href="./authentication.md" desc="Profiles, API keys, resolution order, and self-hosted origins."/>
  <Card title="Read traces" icon="radar" href="./traces.md" desc="Search, inspect, summarize, and export trace evidence."/>
</CardGrid>
