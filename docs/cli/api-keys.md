---
description: Create, scope, rename, and revoke organization and project-scoped API keys with provon api-keys, and manage Gateway usage policies (rate limits and budgets).
updated: 2026-12-31
---

# API keys

`provon api-keys` manages organization-owned API keys and their Gateway usage policies. Keys belong
to the organization: `--scope org` (the default) keys reach every project in it, and
`--scope project` keys are restricted to the resolved project. All subcommands require a resolved
project (`--project`, `PROVON_PROJECT_ID`, or `provon project use`) as the project context; the
CLI calls the project-qualified key routes, which operate on the organization owning the project.
Key management is a browser-session route: run `provon auth login`; an API key may receive
`auth.session_required`.

```mermaid
flowchart LR
  C["create --capabilities"] --> K["sk_provon_… shown once"]
  K --> U["Use in hooks · CI · MCP"]
  K --> R["rename / revoke"]
  K --> P["usage-policies"]
  P --> P1["rate_limit"]
  P --> P2["budget"]
```

## Keys

<Steps>
  <Step title="Create and save the secret">
    `provon api-keys create --name "CI deployment"` returns the plaintext key (`sk_provon_` + 32
    characters) once — store it in a secret manager; list/get never include it. The key is
    organization-scoped by default.
  </Step>
  <Step title="Scope capabilities and reach (optional)">
    `provon api-keys create --name "Read-only telemetry" --capabilities telemetry:read`; omit
    `--capabilities` for the default set below. Pass `--scope project` to restrict the key to the
    resolved project.
  </Step>
  <Step title="Verify">
    `PROVON_API_KEY="<key>" provon traces list`.
  </Step>
</Steps>

| Command           | Arguments / flags                                                | Notes                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-keys list`   | —                                                                | Metadata only: id, name, status, capabilities, timestamps.                                                                                      |
| `api-keys create` | `--name <name>`, `--capabilities <list>`, `--scope org\|project` | Comma-separated capabilities; omit for the default set. `org` (default) reaches every project; `project` is restricted to the resolved project. |
| `api-keys rename` | `<key-id> --name <name>`                                         | `--name` required.                                                                                                                              |
| `api-keys revoke` | `<key-id>`                                                       | Takes effect on later requests; in-flight calls finish.                                                                                         |

### Capabilities

Omitting `--capabilities` grants the ten default capabilities: `telemetry:ingest`,
`telemetry:read`, `guides:read`, `rules:read`, `memory:read`, `memory:write`,
`gateway:invoke`, `guard:invoke`, `model-pricing:read`, `workspace:read`.

Any of these may be named explicitly too: `rules:write`,
`gateway:manage`, `mcp:invoke`, `mcp:manage`, `model-pricing:write`, `workspace:write`,
`models:manage`, `tasks:read`, `tasks:write`, `tasks:run` (and an explicit capability set can omit
`memory:write` for a read-only key). Task runner registration and claim routes require an
organization-scoped key with `tasks:run`; `provon runner start` creates those organization keys for
a browser-login profile. Invalid values fail argument parsing and print the full allowed list. The
capability contract is documented in [API authentication](../api/authentication.md).

## Usage policies

Policies cap Gateway consumption per key, optionally per model. Create one:

```bash
provon api-keys usage-policies create <key-id> --metric requests \
  --mode rate_limit --limit 1000 --window hour
provon api-keys usage-policies create <key-id> --model gpt-4o \
  --metric cost_usd --mode budget --limit 50 --window month
```

| Flag                          | Required | Values / default                                                                  |
| ----------------------------- | -------- | --------------------------------------------------------------------------------- |
| `--metric`                    | yes      | `requests`, `tokens`, `cost_usd`                                                  |
| `--mode`                      | yes      | `rate_limit`, `budget`                                                            |
| `--limit <n>`                 | yes      | Positive integer; units match the metric                                          |
| `--window`                    | yes      | `minute`, `hour`, `day`, `week`, `month`, `quarter`, `year`, `custom`, `lifetime` |
| `--model <model>`             | no       | Scope to one model; omit for the whole key                                        |
| `--custom-window-seconds <n>` | no       | Positive seconds; use with `--window custom`                                      |
| `--enabled`                   | no       | Enabled at creation by default                                                    |

Update and delete:

```bash
provon api-keys usage-policies update <key-id> <policy-id> \
  --limit 2000 --window day --enabled false

provon api-keys usage-policies delete <key-id> <policy-id>
```

`update` accepts `--limit`, `--window`, `--custom-window-seconds`, and `--enabled <true|false>`;
at least one field is required (`api_keys.empty_policy_update`).

## Troubleshooting

| Symptom / code                       | Cause                                       | Fix                                           |
| ------------------------------------ | ------------------------------------------- | --------------------------------------------- |
| `auth.session_required`              | API key used on a management route          | `provon auth login`                           |
| `requireProjectId` / missing project | No project resolved for CLI project context | `provon project use <id>` or `--project <id>` |
| Invalid capability argument          | Typo or unsupported name                    | Use the allowed list printed by the CLI       |
| `api_keys.empty_update`              | `rename` without `--name`                   | Supply `--name`                               |
| `api_keys.empty_policy_update`       | Update with no fields                       | Pass at least one policy field                |
| Policy rejects traffic immediately   | `--limit` too small or wrong metric units   | Raise the limit; check the metric unit        |
| Plaintext key lost                   | Secret shown only at creation               | Revoke and create a replacement               |

## Next

<CardGrid columns="3">
  <Card title="Authentication" icon="key" href="./authentication.md" desc="Profiles, resolution order, and origins."/>
  <Card title="Connectors" icon="plug" href="./connectors.md" desc="Wire GitHub, GitLab, Linear, Jira, Hugging Face."/>
  <Card title="Guides CLI" icon="stethoscope" href="./guides.md" desc="Print organization guides as context or skill."/>
</CardGrid>
