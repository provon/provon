---
description: REST reference for reading the agent-facing guides context.
updated: 2027-01-01
---

# Guides API

Use this API to read the organization's agent-facing guides context. The server resolves the
organization from the API key for Agent requests.

| Caller            | Read route                                                                            |
| ----------------- | ------------------------------------------------------------------------------------- |
| API key           | `GET /v1/guides/context` with `guides:read`                                           |
| Project context   | `GET /v1/projects/:projectId/guides/context` with `project:read` or an authorized key |
| Signed-in session | `GET /v1/organizations/:organizationId/guides/context` with `organization:read`       |

Guides are the **Guide** family of Rules. The
[unified Rules API](./workspace.md#unified-rules) configures built-in and custom guides with
`rules:read` and `rules:write`, including creating and deleting custom guides.

## Route map

| Method | Path                                               | Purpose                                                               |
| ------ | -------------------------------------------------- | --------------------------------------------------------------------- |
| `GET`  | `/v1/guides/context`                               | Enabled guides rendered as agent session context and a skill document |
| `GET`  | `/v1/projects/:projectId/guides/context`           | Project-context twin for a project API key or session                 |
| `GET`  | `/v1/organizations/:organizationId/guides/context` | Session-only organization twin                                        |

## Agent guides context

`GET /v1/guides/context` returns the enabled guides and their rendered agent instructions:

```json
{
  "guides": [
    {
      "id": "gudf...",
      "key": "file-naming",
      "name": "Code file naming",
      "description": "Check that source file names follow the naming convention.",
      "status": "enabled",
      "configuration": {
        "key": "file-naming",
        "include": ["src/**/*.ts"],
        "exclude": [],
        "convention": "kebab-case",
        "regex": null
      }
    },
    {
      "id": "gudf...",
      "key": "custom",
      "name": "Release notes",
      "description": "Summarize user-visible changes before finishing.",
      "status": "enabled",
      "configuration": {
        "key": "custom",
        "title": "Release notes",
        "instruction": "Summarize user-visible changes before finishing.",
        "include": ["docs/**/*.md"],
        "exclude": []
      }
    }
  ],
  "context": "Guides (apply the guides that fit your current task):\n- Code file naming (file-naming): ...",
  "skill": "---\nname: provon-guides\n---\n# Guides\n..."
}
```

`guides` contains only enabled guides. `context` and `skill` are `null` when no enabled guide has
actionable criteria. The same payload is available through `provon guides context`, MCP
`get_guides_context`, session-start hooks, and the DSH plugin.

## Errors

| HTTP  | Code        | When                                                       |
| ----- | ----------- | ---------------------------------------------------------- |
| `401` | —           | Missing or invalid credentials.                            |
| `403` | `FORBIDDEN` | The caller lacks `guides:read` or project read permission. |

## Related

[Guides](../guides/index.md) · [Guide configuration](../guides/configuration.md) ·
[Workspace API · Rules](./workspace.md#unified-rules)
