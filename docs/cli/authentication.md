---
description: Authenticate the Provon CLI with a browser session or an organization/project-scoped API key, manage profiles and origins, and understand flag, env, and profile resolution order.
updated: 2026-12-31
---

# CLI authentication

The CLI keeps named **profiles** in a local `config.json` (mode `0600`). Each profile stores a
credential — a browser user-access token or an organization/project-scoped API key — plus the API
origin, optional OTLP origin, optional default project, and optional organization id.

```mermaid
flowchart TD
  F["--api-key / --project / --org / --profile"] --> R{"Resolve setting"}
  E["PROVON_API_KEY · PROVON_PROJECT_ID · PROVON_ORG_ID · PROVON_PROFILE · PROVON_API_URL"] --> R
  P["Active profile in config.json"] --> R
  D["Built-in default api.provon.dev"] --> R
  R --> C["API client + hooks"]
```

## Choose a credential

| Credential                                                | Commands                                                              | Fits                            |
| --------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------- |
| Browser session (`auth login`)                            | Workspace/org administration, key and connector management, all reads | Interactive machines            |
| Organization or project-scoped API key (`auth token set`) | Traces, guard decisions, guides context, hooks, CI, automation        | Scripts, CI, baked hook configs |

Browser tokens refresh automatically when within 30 seconds of expiry; a failed refresh requires
`provon auth login` again.

## Browser login

<Steps>
  <Step title="Start the flow">
    `provon auth login` starts a loopback callback on `127.0.0.1`, opens the browser, and
    exchanges the PKCE code for user-access tokens.
  </Step>
  <Step title="Authorize">
    Approve in the browser; the CLI stores the credential, the token response's default project,
    and that project's organization id (resolved from your visible projects).
  </Step>
  <Step title="Verify">
    Run `provon auth status` to inspect the resolved credential, origins, project, and sources.
  </Step>
</Steps>

| Flag                | Default        | Meaning                                                  |
| ------------------- | -------------- | -------------------------------------------------------- |
| `--profile <name>`  | active profile | Profile to write                                         |
| `--timeout-ms <ms>` | `120000`       | Wait for authorization; positive integer                 |
| `--no-open`         | off            | Print the authorization URL instead of opening a browser |

A timeout exits with `auth.login_timeout` (exit code 8); an invalid callback exits `auth.invalid_callback` (6).

## Store an API key

```bash
provon auth token set --org "$PROVON_ORG_ID" --api-key "$PROVON_API_KEY"
# Add --project "$PROVON_PROJECT_ID" when project context is also needed.
```

| Flag               | Meaning                                                                              |
| ------------------ | ------------------------------------------------------------------------------------ |
| `--api-key <key>`  | Organization or project-scoped key; also from `--api-key` global or `PROVON_API_KEY` |
| `--project <id>`   | Optional default project for project-scoped routes and task attribution              |
| `--org <id>`       | Default organization for organization-scoped routes (`PROVON_ORG_ID`; global option) |
| `--profile <name>` | Profile to update                                                                    |

Missing key exits `auth.missing_api_key` (3). Hooks require an API key — a browser login cannot be
baked into host configs. Interactive hook/plugin connections use an organization key plus
`--org`; the project comes from the dispatched task.

## Profile management

`provon auth status` shows the resolved credential, origins, project, and sources;
`provon auth profiles` lists profiles and the active one; `provon auth use <name>` switches
active profile; `provon auth logout [--profile <name>]` removes the profile and remotely revokes
browser tokens.

Profile name resolution: `--profile` → `PROVON_PROFILE` → `activeProfile` in the config →
`default`.

## Project context

`provon workspace projects list` inventories projects without changing context;
`provon project use <project-id>` validates access and stores both the project id and that
project's organization id on the profile (exit 5 `project.not_available` if invisible);
`provon project current` shows the resolved project and its source.

## Resolution order

For every request the CLI resolves each setting independently:

| Setting      | Flag        | Environment         | Profile field    | Default                  |
| ------------ | ----------- | ------------------- | ---------------- | ------------------------ |
| API key      | `--api-key` | `PROVON_API_KEY`    | `credential`     | none                     |
| Project      | `--project` | `PROVON_PROJECT_ID` | `projectId`      | none                     |
| Organization | `--org`     | `PROVON_ORG_ID`     | `organizationId` | none                     |
| API origin   | —           | `PROVON_API_URL`    | `apiUrl`         | `https://api.provon.dev` |
| OTLP origin  | —           | `PROVON_OTEL_URL`   | `otelUrl`        | derived (below)          |
| Profile      | `--profile` | `PROVON_PROFILE`    | `activeProfile`  | `default`                |

Config file path: `PROVON_CONFIG_FILE` → `$XDG_CONFIG_HOME/provon/config.json` →
`~/.config/provon/config.json`.

When `otel-url` is unset, it is derived from the API origin: the managed origin maps to
`https://otel.provon.dev/v1`; a custom origin ending in `/v1` is used as-is, otherwise `/v1` is
appended.

## Origins

```bash
provon config get                 # apiUrl + effective otelUrl
provon config get api-url
provon config set api-url https://provon.example.com
provon config set otel-url https://otel.example.com/v1
```

Only `api-url` and `otel-url` are supported; values must be `http(s)` URLs with no trailing slash.

## Key capabilities

A key created without `--capabilities` receives the default set:

| Capability           | Unlocks                               |
| -------------------- | ------------------------------------- |
| `telemetry:ingest`   | Hook / SDK evidence upload            |
| `telemetry:read`     | `traces` read commands                |
| `guides:read`        | Guides context reads                  |
| `rules:read`         | Rules document reads                  |
| `memory:read`        | Memory list/context reads             |
| `memory:write`       | Add, revise, and delete memories      |
| `gateway:invoke`     | Gateway requests                      |
| `guard:invoke`       | Synchronous guard decisions           |
| `model-pricing:read` | Pricing lookups                       |
| `workspace:read`     | Organization/project reads            |
| `tasks:read`         | Task list and thread reads            |
| `tasks:write`        | Create and respond to tasks           |
| `tasks:run`          | Runner registration and run reporting |

Explicitly grantable beyond the default: `rules:write`,
`gateway:manage`, `mcp:invoke`, `mcp:manage`, `model-pricing:write`, `workspace:write`,
`models:manage`, `tasks:read`, `tasks:write`, `tasks:run`. (`memory:write` is already in the default
set so the DSH plugin and API can add memories; pass an explicit read-only set to remove it.) Key
scope is chosen at creation: `org` (default) reaches every project in the organization, `project`
is restricted to one project. Organization-scoped keys are required for task runner registration
and claim routes. Create and scope keys with [API keys](./api-keys.md); the HTTP contract is in
[API authentication](../api/authentication.md#api-keys).

> [!WARNING]
> Organization settings and connector management routes are session-only and may answer an API key
> with `auth.session_required` ("workspace session required"). Use `provon auth login`; the CLI
> synthesizes this code from the server's `UNAUTHORIZED` response.

## Troubleshooting

| Symptom / code               | Cause                             | Fix                                              |
| ---------------------------- | --------------------------------- | ------------------------------------------------ |
| `auth.missing_credential`    | No key/profile                    | `auth login` or `auth token set`                 |
| `auth.session_expired`       | Refresh token expired or rejected | Run `provon auth login` again                    |
| `auth.login_timeout`         | Not authorized in time            | `--timeout-ms 180000` or `--no-open`             |
| `auth.invalid_callback`      | State mismatch / bad callback     | Retry login; use `--no-open`                     |
| `auth.token_exchange_failed` | Code rejected or origin wrong     | Check `PROVON_API_URL`; log in again             |
| `auth.unknown_profile`       | `auth use` name missing           | Create it with `auth token set --profile <name>` |
| `403` on traces/checks       | Missing read capability           | Recreate the key with the capability             |
| Wrong origin                 | Profile points at managed default | `config set api-url <origin>`                    |

## Next

<CardGrid columns="3">
  <Card title="API keys" icon="key" href="./api-keys.md" desc="Create scoped keys and usage policies."/>
  <Card title="Install hooks" icon="terminal" href="./install-hooks.md" desc="Connect agents to the organization with an API key."/>
  <Card title="Workspace" icon="route" href="./workspace.md" desc="Organizations, projects, and membership."/>
</CardGrid>
