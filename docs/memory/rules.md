---
description: Configure what memory should remember with focus points, and how the screening model filters irrelevant conversations before extraction.
updated: 2026-12-20
---

# Memory rules

Memory extraction answers one question: **what should this project remember?**
That is configured as a list of **focus points** in **Rules → Memory**
(`/rules?family=memories`). There is a single Memory policy per project; the
five categories are assigned automatically by the extractor and can be changed
on a memory in the library.

## Focus points

A focus point is a short natural-language statement of a concern worth
remembering, for example:

- `build, test, typecheck and lint commands`
- `coding conventions and naming rules`
- `release and deploy procedures`
- `durable user preferences: language and delivery format`
- `required runtimes, versions and local services`

You can configure up to 200 focus points (each up to 200 characters). Add them
with Enter/comma, paste a comma/new-line separated list, or remove individual
chips. The policy ships with a recommended starter set that you can edit or
delete.

## Two-stage extraction

After a conversation settles, extraction runs in two stages:

```mermaid
flowchart LR
  A["Settled conversation"] --> B["Screening model<br/>(cheap, focus-aware)"]
  B -->|"irrelevant"| Z["Skip extraction"]
  B -->|"relevant"| C["Extractor model"]
  C --> D["Grounding + confidence gate"]
  D --> E["Fingerprint dedup + publish"]
```

1. **Screening (decision model).** A lightweight model judges whether the
   conversation matches any focus point. The screening prompt uses a bounded
   excerpt and a small token budget, so irrelevant conversations cost only a
   cheap classification call and never run the fuller extraction prompt.
2. **Extraction.** Only relevant conversations call the extractor. It emits
   self-contained statements, classifies each into one of the five kinds, and
   must attach a grounded verbatim citation. Candidates below the confidence
   floor (`0.6`) or without a matching citation are rejected.

If the screening call fails or its output cannot be parsed, the pipeline fails
open and runs extraction anyway, so a filter outage never silently suppresses
memory.

## Models

The policy exposes two optional model overrides; both default to the project
decision model when set to **Automatic**:

- **Screening model** — choose a cheap/fast model to keep the pre-filter low
  cost. Automatic uses the project default decision model.
- **Extraction model** — the model that writes the memories. Automatic uses the
  project default decision model.

Extraction needs a configured model in **Settings → Models**. With no usable
model the policy produces no memories and records `model_not_configured`.

## Categories (automatic)

The extractor classifies each memory into one closed category; you do not
configure categories per rule:

| Kind                    | Remembered examples                                                 |
| ----------------------- | ------------------------------------------------------------------- |
| `project_convention`    | Coding conventions, build/test commands, directory and naming rules |
| `user_preference`       | Language/tone, tooling choices, preferred delivery format           |
| `architecture_decision` | Framework choices, boundaries, accepted trade-offs and rationale    |
| `environment_fact`      | Runtimes/versions, local ports and services, setup steps            |
| `workflow`              | Repeatable release, deploy and troubleshooting procedures           |

Identical statements merge by fingerprint: a re-observed fact updates the same
memory instead of creating a duplicate. Forgetting a memory writes a tombstone
that blocks the exact wording from being revived.

## Configure via API

The memory family is a single rule (`key: "memory"`):

```bash
curl -X PATCH "$PROVON_API_URL/v1/projects/$PROJECT_ID/rules/$MEMORY_RULE_ID" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "enabled",
    "configuration": {
      "focusPoints": ["release process", "testing conventions"],
      "screeningModel": null,
      "extractionModel": null
    }
  }'
```

`GET /v1/projects/:projectId/rules` returns the memory policy under
`memory.rules`; `POST /v1/projects/:projectId/rules/reset` restores built-in
defaults.

> [!TIP]
> Keep focus points specific and numerous rather than relying on keyword
> gates: the screening model understands paraphrase and context, while
> keywords only match literal substrings. Raise precision by narrowing focus
> points if the library fills with weak or duplicate facts.
