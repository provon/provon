---
description: The five built-in memory rules, their configuration fields, defaults, and the unified Rules API for enabling and tuning extraction.
updated: 2026-12-19
---

# Memory rules

Memory rules answer **what this project should remember and under which policy**. They are the
third family in the unified Rules surface — alongside guardrails and diagnosis — and are managed
at **Rules → Memory** (`/rules?family=memories`).

## The five built-in rules

| Rule key                 | Remembers                                                        | Default kinds                    |
| ------------------------ | ---------------------------------------------------------------- | -------------------------------- |
| `project-conventions`    | Coding conventions, build/test commands, layout, review workflow | `project_convention`, `workflow` |
| `user-preferences`       | Durable user preferences and working style                       | `user_preference`                |
| `architecture-decisions` | Stable technical decisions, rationale, trade-offs                | `architecture_decision`          |
| `environment-facts`      | Runtimes, versions, endpoints, local services                    | `environment_fact`               |
| `workflows`              | Successful repeatable procedures and runbooks                    | `workflow`                       |

Rules are seeded per project and start disabled except where your onboarding enables them.
Enabling a rule only permits extraction; nothing is written without a cited, threshold-passing
candidate.

## Configuration reference

| Field               | Type             | Default      | Meaning                                                                    |
| ------------------- | ---------------- | ------------ | -------------------------------------------------------------------------- |
| `keywords`          | `string[]`       | `[]`         | When non-empty, only conversations containing a keyword are considered.    |
| `kinds`             | `MemoryKind[]`   | rule default | Categories this rule may write; extractor cannot invent others.            |
| `focus`             | `string[]`       | rule default | Free-text focus areas handed to the extractor.                             |
| `extractionModel`   | `string \| null` | `null`       | Override the deployment extraction model; `null` uses the project default. |
| `minConfidence`     | `number` `0–1`   | `0.6`        | Minimum candidate confidence before publication.                           |
| `ttlDays`           | `number \| null` | `null`       | Lifetime in days (max `3650`); `null` keeps the memory until forgotten.    |
| `maxMemoriesPerRun` | `number` `1–100` | `20`         | Upper bound of memories one extraction run may publish.                    |

Every rule merges identical statements by fingerprint: a re-observed fact updates the same
memory (confidence and citations are merged) and reactivates it if it had expired or been marked
superseded. There is no separate append/revision mode; edit or forget a memory when it is wrong.

String lists are normalized: up to 64 keywords / 32 focus entries, each trimmed and capped at
200 characters; duplicates are removed.

## How a run is gated

```mermaid
flowchart LR
  A["Conversation settled"] --> B{"keywords match?"}
  B -->|"no keywords set / match"| C["Extract candidates"]
  B -->|"configured but no match"| Z["Skip"]
  C --> D{"kind allowed?<br/>confidence ≥ threshold?<br/>citation grounded?"}
  D -->|"yes"| E["Fingerprint dedup + publish"]
  D -->|"no"| Z
  E --> F["Merge into the matching memory"]
```

Extraction runs asynchronously after trace summaries become visible, using the model configured in
**Settings → Models**. Failures are recorded and do not affect trace ingestion or the synchronous
guard path.

## Configure via API

The unified Rules endpoint addresses the family from the stored rule; the PATCH body accepts
`status` and/or `configuration`:

```bash
curl -X PATCH "$PROVON_API_URL/v1/projects/$PROJECT_ID/rules/$RULE_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "enabled",
    "configuration": {
      "minConfidence": 0.75,
      "keywords": ["release", "deploy"],
      "ttlDays": 90
    }
  }'
```

- `GET /v1/projects/:projectId/rules` returns all three families, including `memory.rules`.
- `GET /v1/projects/:projectId/rules/:ruleId` returns one rule view.
- `POST /v1/projects/:projectId/rules/reset` restores built-in defaults.

> [!TIP]
> Start with the defaults and raise `minConfidence` if the library fills with weak or duplicate
> facts. Use `ttlDays` for fast-changing environment details; keep conventions and decisions
> non-expiring.

## Next

- [Memory overview](./index.md) — records, citations, and lifecycle.
- [Agent injection](./injection.md) — put memories in front of the next session.
- [Memory API](../api/memories.md) — list, edit, search, and delete records.
