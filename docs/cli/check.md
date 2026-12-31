---
description: Load project check rules as agent context or a skill document with provon check.
updated: 2026-12-31
---

# Check with the CLI

`provon check` prints the project check rules as context or a skill document so an agent can
apply the rules that fit its current task. Provon does not evaluate work or collect
results.

```mermaid
flowchart LR
  R["Enabled project rules"] -->|"provon check context"| C["Context or SKILL.md"]
  C --> A["Agent applies the rules that fit its current task"]
```

## Print context or skill

```bash
provon check context
provon check context --format skill
```

`context` prints the same bounded session-context block hooks and the DSH plugin inject. `skill`
prints a Markdown `SKILL.md` document for skill-aware agents. Both use the active project
credential: CLI login/profile, `--api-key` / `--project`, or the task runner's
`PROVON_TASK_TRACE_CONFIG` in dispatched runs.

```json
{
  "ok": true,
  "data": {
    "format": "context",
    "text": "Project check rules (apply the rules that fit your current task):\n- Code file naming (...): ...",
    "rules": [{ "key": "file-naming", "status": "enabled" }]
  }
}
```

## Troubleshooting

| Symptom / code            | Cause                                  | Fix                                                       |
| ------------------------- | -------------------------------------- | --------------------------------------------------------- |
| `auth.missing_credential` | No CLI credential or task trace config | Run `provon auth login` or pass `--api-key` / `--project` |

## Next

<CardGrid columns="3">
  <Card title="Checks" icon="stethoscope" href="../checks/index.md" desc="How rules reach the agent as context and skill."/>
  <Card title="Check rules" icon="book-open" href="../checks/rules.md" desc="Built-in rule configuration."/>
  <Card title="Checks API" icon="route" href="../api/checks.md" desc="Read the check context over HTTP."/>
</CardGrid>
