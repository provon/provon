---
description: Built-in check rules — scope, configuration, and agent-facing instructions.
updated: 2026-12-30
---

# Check rules

Check rules form the **Guide** family of Rules. They state what good work looks like and each
rule renders into agent context/skills so the agent can decide whether it applies to the current
task. Configure rules in **Settings → Rules → Guide** or through the
[unified Rules API](../api/workspace.md#unified-rules).

## Built-in rules

| Rule key           | Agent instruction                                              |
| ------------------ | -------------------------------------------------------------- |
| `file-naming`      | Source file name segments follow a naming convention or regex. |
| `required-files`   | Required files exist and, when configured, are non-empty.      |
| `docs-terminology` | Matching documents use preferred terms and avoid retired ones. |
| `docs-structure`   | Matching documents contain the required Markdown headings.     |
| `ui-visual`        | The agent reviews page files against a visual rubric.          |

Rules without actionable criteria (an empty required-file list, terminology list, heading list,
or visual rubric) are not rendered into agent context.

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
rubric makes the rule inactive.

## Configuration

`PATCH /v1/projects/:projectId/rules/:ruleId` accepts `status`, `configuration`, and optional
`expectedRevision`. Configuration patches merge over the stored configuration and are normalized
per rule key; invalid values return `400 INVALID_RULE_REQUEST`; stale revisions return
`409 RULE_REVISION_CONFLICT`.

Removing a rule disables it and resets its configuration to shipped defaults.

## Next

[Checks overview](./index.md) · [Troubleshooting](./troubleshooting.md) ·
[Checks API](../api/checks.md).
