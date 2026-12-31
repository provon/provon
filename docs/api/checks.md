---
description: REST reference for reading the agent-facing check context.
updated: 2026-12-31
---

# Checks API

Use this API to read the project's agent-facing check context. Paths below are relative to
`/v1/projects/:projectId/checks`. There is no public key-only route without a project ID.

| Caller            | Read route     |
| ----------------- | -------------- |
| Project API key   | `checks:read`  |
| Signed-in session | `project:read` |

Check rules are the **Guide** family of Rules. The
[unified Rules API](./workspace.md#unified-rules) configures them with `rules:read` and
`rules:write`.

## Route map

| Method | Path       | Purpose                                                              |
| ------ | ---------- | -------------------------------------------------------------------- |
| `GET`  | `/context` | Enabled rules rendered as agent session context and a skill document |

## Agent check context

`GET /context` returns the enabled rules and their rendered agent instructions:

```json
{
  "rules": [
    {
      "id": "ckrl_...",
      "key": "file-naming",
      "name": "Code file naming",
      "status": "enabled",
      "configuration": {
        "key": "file-naming",
        "include": ["src/**/*.ts"],
        "exclude": [],
        "convention": "kebab-case",
        "regex": null
      }
    }
  ],
  "context": "Project check rules (apply the rules that fit your current task):\n- Code file naming (...): ...",
  "skill": "---\nname: provon-checks\n---\n# Project check rules\n..."
}
```

`context` and `skill` are `null` when no enabled rule has actionable criteria. The same payload is
available through `provon check context`, MCP `get_check_context`, session-start hooks, and the DSH
plugin.

## Errors

| HTTP  | Code        | When                                                       |
| ----- | ----------- | ---------------------------------------------------------- |
| `401` | —           | Missing or invalid credentials.                            |
| `403` | `FORBIDDEN` | The caller lacks `checks:read` or project read permission. |

## Related

[Checks](../checks/index.md) · [Check rules](../checks/rules.md) ·
[Workspace API · Rules](./workspace.md#unified-rules)
