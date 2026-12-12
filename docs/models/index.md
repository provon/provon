---
description: 'Decision models in Provon: hosted SystemOne-compatible models and third-party decision providers behind one typed SystemOne contract.'
updated: 2026-12-12
---

# Models

Decision models answer typed questions about a serialized agent `state` with calibrated
probabilities instead of generating text. Provon uses them as one of the three guard engines —
alongside deterministic rules and arbitrary LLM detectors — and as reviewers for diagnostic
Findings.

## In this section

| Page            | What it covers                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| Decision models | Hosted providers (Liquid AI, Fastino, Typesafe, SubQ), question types, routing, and custom endpoints. |

## How decision models fit

Every decision model speaks the same SystemOne-style contract:

```text
POST /v1/systemone
{ "state": ..., "questions": { ... }, "images?": ... }
-> { "answers": { ... }, "usage?": { ... } }
```

Provon routes these requests with the same project keys, provider credentials, routing, limits,
trace capture, and metering as model chat traffic. A decision model can be connected as a hosted
provider or as a custom SystemOne-compatible endpoint.

Decision models are non-generative: they return probabilities and candidates, not prose. Use a
text LLM detector or the findings reviewer for open-ended analysis; see
[Guardrails](../guardrails/index.md) for how rules, decision models, and any LLM combine.
