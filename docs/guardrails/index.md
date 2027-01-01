---
description: Guardrails inspect prompts, tool calls, and streamed output with deterministic and model-backed organization rules — log, rewrite, or block before content reaches the model or client.
updated: 2026-12-31
---

# Guardrails

Guardrails are synchronous checks on content crossing the model/tool boundary. A rule records,
rewrites, or blocks the exchange through the [SDKs](../connect/sdks.md) or
[agent hooks](../connect/agent-hooks.md). Enforce rules belong to the organization and are shared
by every project in it. Model-backed checks run server-side with a model from
**Organization Settings → Models**.

```mermaid
flowchart TB
  A["Prompt / tool call / output"] --> B{"Rail"}
  B -->|"input / tool / output"| C["Deterministic checks first"] --> D{"Borderline?"}
  D -->|"yes"| M["Bounded model checker"] --> G["Single ordered gate"]
  D -->|"no"| G
  G -->|"allow"| R["Proceed + trace"]
  G -->|"block / transform"| S["Stop or rewrite + trace"]
```

> [!TIP]
> Start with one deterministic rule — **Custom policy terms** (`provon.guard.word-list`): add a
> term, action **Block**, enable, **Test a call**. No provider key needed.
> [Quickstart](../get-started/quickstart.md) · [rule catalog](./rules.md).

## Choose a family

<CardGrid columns="3">
  <Card title="Sensitive data" icon="shield-check" href="./sensitive-data.md" desc="PII and secrets detection both directions; placeholder, mask, or HMAC redaction."/>
  <Card title="Prompt safety" icon="sparkles" href="./prompt-safety.md" desc="Injection defense layers, content policy, custom terms, prompt leakage."/>
  <Card title="Tool governance" icon="wrench" href="./tool-governance.md" desc="Denylists, argument conditions, loops, schemas, action authorization."/>
  <Card title="Semantic & output" icon="book-open" href="./semantic-and-output.md" desc="Natural-language policies, JSON Schema contracts, budgets."/>
  <Card title="Testing & evidence" icon="radar" href="./testing-and-observability.md" desc="Dry run vs preview, trace events, 409 contract, rollout."/>
  <Card title="Rule catalog" icon="book-marked" href="./rules.md" desc="All 17 plugin ids, directions, actions, config shapes."/>
</CardGrid>

## Actions and status

Each rule is an independent control — no project-wide mode downgrades every rule. The card badge
shows **Off**, **Log**, **Block**, or **Redact/Limit** and changes the action directly.

| Action                         | Runtime behavior                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `audit` / **Log**              | Record only; a would-block emits `provon.guard.would_action`.                               |
| `block` / **Block**            | HTTP `409`, or terminate an in-progress stream when the match lands after delivery started. |
| `transform` / **Redact/Limit** | Rewrite content (redact PII/secrets) or lower a limit (e.g. completion tokens).             |

A rule supports only its executable actions; invalid pairs are rejected `400` at write time, never
reinterpreted at request time.

## Where rules inspect

| Rail       | Inspects                                       | Typical rules                                       |
| ---------- | ---------------------------------------------- | --------------------------------------------------- |
| **Input**  | Decoded messages, context, declared tool calls | PII, secrets, injection, budgets, denylist          |
| **Tool**   | Calls before execution; untrusted results      | Denylist, duplicates, error loops, result injection |
| **Output** | Candidate text, call arguments, SSE chunks     | Schema, content safety, leakage, redaction          |

The input evaluator owns order, re-scans rewritten samples after every transform, and runs one
ordered blocking gate. Output adds a chunk scanner with carry windows plus a buffered segment path
for rules needing the full answer. Hooks and SDKs evaluate the pre-execution subset — denylist,
PII, secret leak, word list, semantic policy; rules needing a request body or full output run only on
payloads that include it.

## Evaluation layering and order

Deterministic regex/similarity/schema/counter rules run locally first and settle clear cases;
injection heuristics then emit block or suspicious, escalating only suspicious input to a bounded
model checker (timeouts, caps, content-hash cache, explicit fail policy); every check/match is
recorded without inspected text. Slow checkers may run parallel to the upstream call; verdicts use a
bounded LRU/TTL cache keyed by content hash.

Rules use the fixed engine order unless `priority` is set (higher first, plugin-id tie-break):
budgets → output contracts/tool governance → system-prompt leak → PII → secrets → word list →
semantic/injection/content-safety. Non-model checks run before model reviews so checkers see
redacted content.

## Configure

All three rule families live in **Organization Settings → Rules**
(`/settings/organizations/:slug/rules`): **Enforce** (guardrails),
**Guide** ([guides](../guides/index.md)), and **Learn** ([memory rules](../memory/rules.md)).
One organization Rules document applies to every project; there is no project inheritance layer.
Choose **Enforce** to filter them. The section
covers state, action/params, failure strategy, evidence capture, priorities, templates, profile
import/export, Test/dry-run, hit stats, and **Observe all** / **Pause all** bulk actions.

| Surface     | Entry                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| Workbench   | **Organization Settings → Rules → Enforce**                                                                   |
| Unified API | `GET/PATCH /v1/organizations/:organizationId/rules[/:ruleId]`, `PUT .../rules/family-settings/enforce`        |
| Profile API | `GET/PUT /v1/organizations/:organizationId/gateway/guardrails` (same store, profile shape)                    |
| Project API | `/v1/projects/:projectId/rules...` and `.../gateway/guardrails` — same organization rules for API-key callers |

Contract and revision checks: [Workspace API](../api/workspace.md#unified-rules).

## Rollout

<Steps>
  <Step title="Shadow">
    Start in **Log** on representative traffic; review `provon.guard.would_action` and hit stats,
    or use **Observe all rules**.
  </Step>
  <Step title="Test">
    Use **Test a call** (dry run = one rule alone; preview = real pipeline) on allow/block samples
    — [testing](./testing-and-observability.md).
  </Step>
  <Step title="Enforce">
    Switch rules to **Block** one by one; verify clients handle the
    [`409` contract](./testing-and-observability.md#block-contract).
  </Step>
  <Step title="Version">
    Export the profile to version/move it; templates replace the profile and start in **Audit**.
  </Step>
</Steps>

## Boundaries

> [!WARNING]
> Guardrails cover only connected boundaries: direct model calls and tools outside an installed hook
> bypass them. A pass means no configured rule matched — not that the task succeeded.

- They do not grant permissions or execute tools; application/execution authorization stays in your
  layer and cannot be widened by a guardrail.
- Model checkers run through the server path that does not re-enter guardrails — no checker recursion.
- Evidence stores categories, hashes, measurements only; raw prompts, policy text, and replacements
  are never persisted.
- Provon is an enforcement engine, not a policy authority: term lists, allowlists, policies are
  operator-owned — [neutrality](./prompt-safety.md#policy-ownership-and-neutrality).

## Troubleshooting

| Symptom                 | Fix                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| Rule never fires        | Check enabled, direction includes the sample side, and action is not Log if a block is expected.              |
| `not_evaluated` in test | Sample lacks the dependency (schemas, tool name for `tool_call`, …).                                          |
| Save returns `400`      | Unsupported action/rule pair, unknown id/category, or out-of-range parameter.                                 |
| Streamed secret leaked  | Chunk mode cannot retract bytes; use `streamMode: "segment"` under Enforce.                                   |
| Model rule inert        | No checker model and policy not closed; set **Organization Settings → Models** or `onCheckerError: "closed"`. |

## Next

<CardGrid columns="3">
  <Card title="Rule catalog" icon="book-marked" href="./rules.md" desc="Every plugin id, direction, action, config shape."/>
  <Card title="Testing & evidence" icon="radar" href="./testing-and-observability.md" desc="Dry-run/preview, events, block/rewrite contracts."/>
  <Card title="Guides" icon="stethoscope" href="../guides/index.md" desc="Deliver organization guides to agents as context and skill."/>
</CardGrid>
