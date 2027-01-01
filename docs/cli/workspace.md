---
description: Manage Provon organizations, projects, membership roles, and invitations from the CLI with provon workspace organizations and projects.
updated: 2026-12-31
---

# Workspace and projects

`provon workspace` administers the tenancy hierarchy: organizations contain projects, and
membership roles apply at either level. Reads accept an API key with `workspace:read`;
administration routes typically need a browser session (`provon auth login`).

```mermaid
flowchart TD
  O["Organization"] --> P1["Project A"]
  O --> P2["Project B"]
  O --> M1["Org members · invites · roles"]
  O --> C1["Org config · Agents · Rules · Models · API keys · Memories"]
  P1 --> M2["Project role overrides"]
  P1 --> D1["Traces · Tasks · Connectors"]
```

## Pick the active project

Listing inventories projects without changing context. Select the default for the active profile
with the separate `project` command:

```bash
provon workspace projects list
provon project use <project-id>     # validates visibility, stores project id + organization id
provon project current
```

`project use` fails with `project.not_available` (exit 5) if the credential cannot see the id. It
also stores the selected project's organization id on the profile, so organization-scoped commands
follow the project you chose.

## Organizations

```bash
provon workspace organizations list                       # alias: orgs
provon workspace organizations create "My Org"
provon workspace organizations update <id> --name "New Name" --slug new-slug
provon workspace organizations invite <org-id> <email> --role MEMBER
provon workspace organizations set-member-role <org-id> <member-id> --role ADMIN
```

| Command             | Required arguments / flags                               |
| ------------------- | -------------------------------------------------------- |
| `list`              | —                                                        |
| `create`            | `<name>`                                                 |
| `get`               | `<organization-id>`                                      |
| `update`            | `<organization-id>`; `--name` and/or `--slug`            |
| `invite`            | `<organization-id> <email>`; `--role` (default `MEMBER`) |
| `revoke-invitation` | `<organization-id> <invitation-id>`                      |
| `set-member-role`   | `<organization-id> <member-id> --role`                   |
| `remove-member`     | `<organization-id> <member-id>`                          |

## Projects

```bash
provon workspace projects create "My Project" --organization-id <org-id> --description "…"
provon workspace projects update <project-id> --name "New Name" --slug new-slug
provon workspace projects set-member-role <project-id> <user-id> --role ADMIN
```

| Command              | Required arguments / flags                                 |
| -------------------- | ---------------------------------------------------------- |
| `list`               | —                                                          |
| `create`             | `<name> --organization-id <id>`; optional `--description`  |
| `get`                | `<project-id>`                                             |
| `update`             | `<project-id>`; `--name`, `--slug`, and/or `--description` |
| `delete`             | `<project-id>`                                             |
| `set-member-role`    | `<project-id> <user-id> --role`                            |
| `remove-member-role` | `<project-id> <user-id>`                                   |

## Roles

Role values are uppercase and validated by the parser:

| Role     | Scope                             |
| -------- | --------------------------------- |
| `OWNER`  | Full organization control         |
| `ADMIN`  | Member and project administration |
| `MEMBER` | Default access for invites        |
| `VIEWER` | Read-only access                  |

Lowercase or unknown roles are rejected as invalid arguments.

## Troubleshooting

| Symptom / code                                         | Cause                                | Fix                                           |
| ------------------------------------------------------ | ------------------------------------ | --------------------------------------------- |
| `auth.session_required` on writes                      | API key on an admin route            | `provon auth login`                           |
| `projects.missing_organization`                        | `create` without `--organization-id` | Pass the id from `organizations list`         |
| `organizations.empty_update` / `projects.empty_update` | Update with no fields                | Supply `--name`, `--slug`, or `--description` |
| `project.not_available`                                | Id not visible to this credential    | List projects or switch profile               |
| New project not active                                 | `create` does not set the default    | Run `provon project use <project-id>`         |
| Role rejected                                          | Lowercase or typo                    | Use `OWNER`, `ADMIN`, `MEMBER`, or `VIEWER`   |

## Next

<CardGrid columns="3">
  <Card title="Authentication" icon="key" href="./authentication.md" desc="Profiles, sessions, and API keys."/>
  <Card title="API keys" icon="key" href="./api-keys.md" desc="Create organization or project-scoped keys."/>
  <Card title="Connectors" icon="plug" href="./connectors.md" desc="Connect trackers to project settings."/>
</CardGrid>
