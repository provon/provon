---
description: Print organization guides as agent context or a skill document with provon guides.
updated: 2027-01-01
---

# Guides with the CLI

`provon guides` prints the organization's guides as context or a skill document so an agent can
apply the guides that fit its current task. Provon does not evaluate work or collect results.

```mermaid
flowchart LR
  R["Enabled organization guides"] -->|"provon guides context"| C["Context or SKILL.md"]
  C --> A["Agent applies the guides that fit its current task"]
```

## Print context or skill

```bash
provon guides context
provon guides context --format skill
```

`context` prints the same bounded session-context block hooks and the DSH plugin inject. `skill`
prints a Markdown `SKILL.md` document for skill-aware agents. With an API key, the service
resolves the organization from the key. This works for interactive and dispatched sessions.
With a signed-in CLI profile, the organization comes from the selected workspace.

```json
{
  "ok": true,
  "data": {
    "format": "context",
    "text": "Guides (apply the guides that fit your current task):\n- Code file naming (...): ...",
    "guides": [{ "key": "file-naming", "status": "enabled" }]
  }
}
```

## Troubleshooting

| Symptom / code            | Cause                                  | Fix                                          |
| ------------------------- | -------------------------------------- | -------------------------------------------- |
| `auth.missing_credential` | No CLI credential or task trace config | Run `provon auth login` or pass `--api-key`. |

## Next

<CardGrid columns="3">
  <Card title="Guides" icon="stethoscope" href="../guides/index.md" desc="How guides reach the agent as context and skill."/>
  <Card title="Guide configuration" icon="book-open" href="../guides/configuration.md" desc="Built-in and custom guide configuration."/>
  <Card title="Guides API" icon="route" href="../api/guides.md" desc="Read the guides context over HTTP."/>
</CardGrid>
