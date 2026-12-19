---
description: Configure project connectors for GitHub, GitLab, Linear, Jira, and Hugging Face with provon connectors — config files, secrets, enablement, and deletion.
updated: 2026-12-19
---

# Connectors

`provon connectors` stores project connector configuration, secrets, and enabled state.
Interactive OAuth and issue search stay in the Workbench; the CLI persists the non-secret config
and token so [`provon findings handoff`](./findings.md) can create work items. Connector routes
are session-scoped — use `provon auth login`; a project key may return `auth.session_required`.

```mermaid
flowchart LR
  K["Kind<br/>github · gitlab · linear · jira · huggingface"] --> U["connectors update"]
  C["--config-file JSON"] --> U
  S["--secret / --secret-stdin"] --> U
  U --> E["--enabled"]
  E --> H["findings handoff"]
  U --> D["connectors delete"]
```

## Supported kinds and config fields

| Kind          | Role                    | Config object fields                                               |
| ------------- | ----------------------- | ------------------------------------------------------------------ |
| `github`      | Issue tracker           | `accountName`, `defaultOwner`, `defaultRepo`                       |
| `gitlab`      | Issue tracker           | `instanceUrl`, `accountName`, `defaultNamespace`, `defaultProject` |
| `linear`      | Issue tracker           | `workspaceName`, `defaultTeamId`, `defaultProjectId`               |
| `jira`        | Issue tracker           | `siteUrl`, `defaultProjectKey`, `defaultIssueType`                 |
| `huggingface` | Model / artifact source | `accountName`, `defaultRepo`                                       |

## List

```bash
provon connectors list
```

Returns `{ connectors: [...] }` with each kind's configuration and status; secrets are never
printed.

## Configure or enable

```bash
provon connectors update github --enabled \
  --config-file ./github-config.json --secret "$GITHUB_TOKEN"
# github-config.json:
# {"accountName":"provon","defaultOwner":"provon","defaultRepo":"provon"}
```

Pipe the secret instead of passing it on argv:

```bash
printf '%s' "$GITHUB_TOKEN" | provon connectors update github --enabled \
  --config-file ./github-config.json --secret-stdin
```

| Flag                       | Meaning                                            |
| -------------------------- | -------------------------------------------------- |
| `--config-file <path>`     | JSON **object** of kind-specific non-secret fields |
| `--secret <value>`         | Token/secret; omitted fields keep prior values     |
| `--secret-stdin`           | Read the secret from stdin (avoids shell history)  |
| `--enabled` / `--disabled` | Set enabled state                                  |

Rules enforced by the CLI:

- At least one change is required — config, secret, or state — else `connectors.missing_update`.
- `--enabled` and `--disabled` together fail with `connectors.conflicting_state`.
- The config file must be a JSON object (`connectors.invalid_config`).
- State-only updates need no config or secret and call the enable endpoint directly.

## Delete

```bash
provon connectors delete github
```

Removes the connector configuration for the kind; the CLI returns `{ kind, deleted: true }`.

## Troubleshooting

| Symptom / code                 | Cause                            | Fix                                                        |
| ------------------------------ | -------------------------------- | ---------------------------------------------------------- |
| `auth.session_required`        | Project key on connector routes  | `provon auth login`                                        |
| `connectors.missing_update`    | No config, secret, or state      | Pass at least one update flag                              |
| `connectors.conflicting_state` | Both state flags                 | Use one of `--enabled` / `--disabled`                      |
| `connectors.invalid_config`    | File is not a JSON object        | Validate with `jq . file.json`                             |
| Unsupported kind               | Typo                             | Use one of the five kinds above                            |
| Handoff fails while enabled    | Missing secret or default target | Re-run `update` with `--secret` and complete config fields |

## Next

<CardGrid columns="3">
  <Card title="Findings handoff" icon="stethoscope" href="./findings.md" desc="Create and sync tracker work items from Findings."/>
  <Card title="API keys" icon="key" href="./api-keys.md" desc="Manage the credential used by automation."/>
  <Card title="Workspace" icon="route" href="./workspace.md" desc="Projects and membership roles."/>
</CardGrid>
