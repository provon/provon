# CLI Authentication

The CLI supports browser-based user authorization and project API keys. Local profiles store the
selected credential, API origin, OTLP origin, and default project context.

## Prerequisites

- The `provon` binary on `PATH`.
- For browser login: a browser on the same machine and reachability to the configured API origin.
- For API keys: a project id and a key created in the Workbench or with `provon api-keys create`.

## Interactive Login

```bash
provon auth login
```

The command starts a loopback callback server on `127.0.0.1`, opens the browser for
authorization, exchanges the code for a user-access credential, and stores it in the active
profile. Use `--no-open` to print the authorization URL instead of opening a browser.

```text
--profile <name>      Profile name
--timeout-ms <ms>     Maximum time to wait for browser authorization (default 120000)
--no-open             Print the authorization URL instead of opening a browser
```

Inspect or remove the profile:

```bash
provon auth status
provon auth logout
```

`auth status` reports `authenticated`, the resolved API URL, active project id, credential type
(`user_access` or `project_api_key`), and the profile source.

Manage multiple profiles:

```bash
provon auth profiles
provon auth use <name>
```

Creating a profile makes it active; commands without `--profile` / `PROVON_PROFILE` use the
stored active profile. A browser-login credential can manage workspace-scoped resources
(API keys, connectors, Gateway settings), but it cannot be baked into hooks — use a project
API key for `provon setup guard` (which installs the guard and trace hooks).

## Credential Scope

Project API keys are the automation credential for traces, Findings, Gateway provider keys,
guardrail profiles, model pricing, and hook installation. They cannot access
workspace-session routes: `api-keys`, `connectors`, `gateway settings`, `gateway routing`,
`gateway observability`, and workspace mutations return `auth.session_required` even when the key
has the matching capability. Run `provon auth login` for those commands, or use
`provon doctor` to check the active credential and API reachability.

## Project API Key

Use an API key for service automation and CI:

```bash
provon auth token set \
  --api-key "$PROVON_API_KEY" \
  --project "$PROVON_PROJECT_ID"
```

```text
--api-key <key>    Provon project API key
--project <id>     Default project id for workspace-scoped routes
--profile <name>   Profile name
```

### Capability Requirements

The key's capabilities determine which commands can run. A key created without an explicit
capability list receives the default set:

| Default capability   | Covers                                                                     |
| -------------------- | -------------------------------------------------------------------------- |
| `telemetry:ingest`   | OTLP uploads from agent hooks and SDKs                                     |
| `telemetry:read`     | `traces list`, `get`, `overview`, `stats`, conversations, users            |
| `diagnostics:read`   | `findings list/get`, `findings rules list/get`                             |
| `rules:read`         | Read the unified Rules document (enforcement + diagnosis)                  |
| `gateway:invoke`     | Proxied Gateway requests                                                   |
| `evaluations:invoke` | Unified eval stages: tool-call decisions and settled conversation analysis |
| `model-pricing:read` | Model pricing lookups used by Gateway responses                            |
| `workspace:read`     | Organization and project read commands                                     |

Additional grantable capabilities: `diagnostics:write`, `rules:write`, `gateway:manage`,
`model-pricing:write`, `workspace:write`, `models:manage`. For example, Finding
review updates, backfills, and handoffs require `diagnostics:write`; Rule configuration writes
require `rules:write`; Gateway provider administration requires `gateway:manage`. See
[API keys](./api-keys.md) for creating keys and usage policies.

## Project Context

List available projects and select the default for the active profile:

```bash
provon workspace projects list
provon project use <project-id>
provon project current
```

Project-qualified Workspace routes require a selected project, supplied by `project use`, the
`--project` flag, or `PROVON_PROJECT_ID`.

## Resolution Order

```mermaid
flowchart LR
  Flag[CLI flag] --> Env[Environment variable]
  Env --> Profile[Active local profile]
  Profile --> Default[Built-in default]
```

Per setting:

| Setting            | Flag        | Environment variable | Profile field | Built-in default                   |
| ------------------ | ----------- | -------------------- | ------------- | ---------------------------------- |
| API key            | `--api-key` | `PROVON_API_KEY`     | `credential`  | none                               |
| Project id         | `--project` | `PROVON_PROJECT_ID`  | `projectId`   | none                               |
| API origin         | none        | `PROVON_API_URL`     | `apiUrl`      | `https://<your-provon-api-origin>` |
| OTLP traces origin | none        | `PROVON_OTEL_URL`    | `otelUrl`     | derived from API origin            |
| Profile name       | `--profile` | `PROVON_PROFILE`     | `default`     | `default`                          |

The profile file lives at `~/.config/provon/config.json` (override with `XDG_CONFIG_HOME` or
`PROVON_CONFIG_FILE`). Browser access tokens refresh automatically; a failed refresh requires
`provon auth login` again.

> [!NOTE]
> `provon setup` reads credentials from the `--project` / `--api-key` flags, `PROVON_PROJECT_ID` /
> `PROVON_API_KEY`, or the active profile. Hook installation needs a project API key; a browser
> login alone is rejected with `setup.hooks.missing_project_api_key`.

## Configure Origins

```bash
provon config get
provon config get api-url
provon config set api-url http://127.0.0.1:3000
provon config set otel-url http://127.0.0.1:3000/v1
```

Supported settings are `api-url` and `otel-url`. When `otel-url` is unset, the OTLP traces URL
is derived from the API origin: a custom API origin gets `/v1/traces` appended when the path does
not already end in `/traces`.

## Success Check

```bash
provon auth status
```

A healthy result shows `authenticated: true`, the expected `apiUrl`, and a non-empty
`projectId` when project-scoped commands are planned.

## Troubleshooting

| Symptom                       | Likely cause                                           | Fix                                                                             |
| ----------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `auth.missing_credential`     | No profile credential and no `--api-key`               | `provon auth login` or `provon auth token set`                                  |
| `auth.session_expired`        | Refresh token expired or invalid                       | Run `provon auth login` again                                                   |
| `auth.login_timeout`          | Browser authorization not completed within the timeout | Re-run with `--timeout-ms 180000`, or use `--no-open` and open the URL manually |
| `auth.invalid_callback`       | Callback state mismatch or blocked redirect            | Close other browser sessions for the same origin and retry                      |
| `HTTP_403` on traces/findings | Key missing `telemetry:read` / `diagnostics:read`      | Create a key with the required capabilities                                     |
| `MISSING_PROJECT_ID`          | No active project                                      | `provon project use <id>` or pass `--project <id>`                              |
| Wrong origin after install    | Profile points at the managed default                  | `provon config set api-url <self-hosted-url>`                                   |
