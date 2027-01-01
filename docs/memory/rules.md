---
description: Configure what memory should remember with focus points and the extraction model.
updated: 2026-12-31
---

# Memory rules

Memory extraction answers one question: **what should this organization remember?**
That is configured as a list of **focus points** in
**Organization Settings → Rules → Learn**. There is a single Memory policy per organization,
shared by every project in it.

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

## Extraction

After a conversation settles, one extractor call runs:

```mermaid
flowchart LR
  A["Settled conversation"] --> B["Extractor model"]
  B --> C["Grounding + confidence gate"]
  C --> D["Fingerprint dedup + publish"]
```

The extractor emits self-contained statements and must attach a grounded
verbatim citation. Candidates below the confidence floor (`0.6`) or without a
matching citation are rejected. The model returns no memories when the
conversation contains nothing durable that matches the focus points. Extracted
memories belong to the organization and default to `project` visibility with
the conversation's project; curate visibility in the organization library.

## Model

The policy has one optional model override, **Extraction model**. When left on
**Auto** it routes through Auto Router.

Extraction needs a chat model in **Organization Settings → Models**; decision-only models
cannot serve it. With no usable model the policy produces no memories and the
run records `model_not_configured`.

The same focus points and extraction model also steer
[memory reconciliation](./index.md#who-writes-memory): the offline pass that aligns the library
with a window of newer conversation evidence. Reconciliation has no separate rule or model
settings.

Identical statements merge by fingerprint within the same visibility scope:
a re-observed fact updates the same memory instead of creating a duplicate.
Archiving a memory removes it from agent context while keeping it in the
organization library; deleting it removes it for everyone.

## Configure via API

The learn family is a single rule (`key: "memory"`), stored in the organization Rules document:

```bash
curl -X PATCH "$PROVON_API_URL/v1/organizations/$ORGANIZATION_ID/rules/$MEMORY_RULE_ID" \
  -H "Cookie: $PROVON_WORKBENCH_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "enabled",
    "configuration": {
      "focusPoints": ["release process", "testing conventions"],
      "extractionModel": null
    }
  }'
```

`GET /v1/organizations/:organizationId/rules` returns the memory policy under
`learn.rules`; `POST /v1/organizations/:organizationId/rules/reset` restores built-in
defaults. Project-qualified routes (`/v1/projects/:projectId/rules...`) resolve the project's
organization and accept `rules:read` / `rules:write` API keys for the same policy.

> [!TIP]
> Keep focus points specific rather than relying on keywords: the extractor
> understands paraphrase and context. Raise precision by narrowing focus
> points if the library fills with weak or duplicate facts.
