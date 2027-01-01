---
description: Built-in and custom guides — scope, configuration, and agent-facing instructions.
updated: 2027-01-01
---

# Guide configuration

Guides form the **Guide** family of Rules. They state what good work looks like and each guide
renders into agent context/skills so the agent can decide whether it applies to the current task.
Guides are organization configuration shared by every project in the organization. Configure them
in **Organization Settings → Rules → Guide** or through the
[unified Rules API](../api/workspace.md#unified-rules).

## Built-in guides

| Guide key          | Agent instruction                                              |
| ------------------ | -------------------------------------------------------------- |
| `file-naming`      | Source file name segments follow a naming convention or regex. |
| `required-files`   | Required files exist and, when configured, are non-empty.      |
| `docs-terminology` | Matching documents use preferred terms and avoid retired ones. |
| `docs-structure`   | Matching documents contain the required Markdown headings.     |
| `ui-visual`        | The agent reviews page files against a visual rubric.          |

Built-in guides without actionable criteria (an empty required-file list, terminology list, heading
list, or visual rubric) are not rendered into agent context.

### `file-naming`

```json
{
  "include": ["src/**/*.{ts,tsx,js,jsx,svelte}"],
  "exclude": ["**/*.test.*", "**/__fixtures__/**", "**/__mocks__/**"],
  "convention": "kebab-case",
  "regex": null
}
```

Conventions: `kebab-case`, `snake-case`, `camel-case`, `pascal-case`, `regex`. A regex convention
requires `regex` (max 500 chars) and is validated when saved. The context tells the agent that
every dot-separated segment of the file stem must match. Deleted files are not checked.

### `required-files`

```json
{
  "files": [
    { "pattern": "README.md", "nonEmpty": true },
    { "pattern": "docs/**/*.md", "nonEmpty": false }
  ]
}
```

### `docs-terminology`

```json
{
  "include": ["**/*.md", "**/*.mdx"],
  "terms": [{ "prefer": "Provon", "avoid": ["provon app"] }],
  "caseSensitive": false
}
```

### `docs-structure`

```json
{
  "include": ["**/*.md", "**/*.mdx"],
  "requiredHeadings": ["Overview", "Verification"]
}
```

Matching is case-insensitive on Markdown heading text.

### `ui-visual`

```json
{
  "include": ["**/*.html", "**/*.md", "**/*.txt"],
  "rubric": "Primary action is visible above the fold and contrast meets WCAG AA."
}
```

The rubric is injected into the agent's context so the agent reviews the page itself. An empty
rubric makes the guide inactive.

## Custom guides

Organizations can add custom guides beyond the built-in catalog. A custom guide renders as:

```text
- Release notes (custom): Applies to files matching `docs/**/*.md`. Summarize user-visible changes before finishing.
```

Its configuration carries:

| Field         | Meaning                                                                   |
| ------------- | ------------------------------------------------------------------------- |
| `title`       | Required guide title (max 120 chars); shown in context and the Workbench. |
| `instruction` | Required instruction text for the agent (max 2000 chars).                 |
| `include`     | Optional glob patterns for the files or documents the guide applies to.   |
| `exclude`     | Optional glob patterns excluded from the guide scope.                     |

Create a custom guide with `POST /v1/organizations/:organizationId/rules` (session) or the
project-qualified `POST /v1/projects/:projectId/rules` with a `rules:write` key:

```json
{
  "owner": "guide",
  "configuration": {
    "title": "Release notes",
    "instruction": "Summarize user-visible changes before finishing.",
    "include": ["docs/**/*.md"],
    "exclude": []
  }
}
```

The response is `201 { "revision": 1, "rule": { "id": "gudf…", "key": "custom", … } }`. Update a
custom guide's title, instruction, or scope through `PATCH /v1/…/rules/:ruleId`; delete it with
`DELETE /v1/…/rules/:ruleId`. Built-in guides cannot be deleted — disable them or reset their
configuration instead. Invalid custom guides (missing title or instruction, invalid field types,
or over-long text) return `400 INVALID_RULE_REQUEST`.

## Configuration

`PATCH /v1/organizations/:organizationId/rules/:ruleId` (session) — or the project-qualified
`PATCH /v1/projects/:projectId/rules/:ruleId` with a `rules:write` key — accepts `status`,
`configuration`, and optional `expectedRevision`. Both operate on the organization's Rules
document. Configuration patches merge over the stored configuration and are normalized per guide
key; invalid values return `400 INVALID_RULE_REQUEST`; stale revisions return
`409 RULE_REVISION_CONFLICT`.

Removing a built-in guide disables it and resets its configuration to shipped defaults. Removing a
custom guide deletes it.

## Next

[Guides overview](./index.md) · [Troubleshooting](./troubleshooting.md) ·
[Guides API](../api/guides.md).
