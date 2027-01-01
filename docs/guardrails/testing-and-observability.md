---
description: Test guardrails before blocking with dry run and preview, read provon.guard.check/match events, handle the 409 block contract and rewrite headers, and roll out in layers.
updated: 2026-12-19
---

# Testing, evidence, and contracts

Every rule can be exercised before blocking traffic, and every decision is bounded trace evidence.

```mermaid
flowchart LR
  S["Sample"] --> D{"Mode"}
  D -->|"dry run"| DR["Each rule alone"]
  D -->|"preview"| PV["Real order + transforms + gate"]
  DR --> R{"expected allow/block"}
  PV --> R
  R -->|"FP"| L["Log / tune"] --> E["Enforce"]
  R -->|"match"| E
```

## Dry run vs preview

| Mode        | Question                         | Semantics                                                                                                                       |
| ----------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Dry run** | What does each rule think alone? | Every rule gets the original sample independently; only intra-rule steps share state. No cross-rule transform or short-circuit. |
| **Preview** | What would the live pipeline do? | Real ordering, transformations, fresh samples, blocking short-circuit, no side effects.                                         |

Both accept optional `endpoint` and `requestBody` with a response `sample`; `target` is `input`,
`output`, `tool_call`, or `tool_result` (tool targets need `toolName`). Missing dependencies are
`not_evaluated`, never passes; model failures keep each rule's fail policy. A `tool_call` preview runs
the hook subset — denylist, PII, secret leak, word list, semantic — so argument PII/secrets can
block.

## Test workflow

<Steps>
  <Step title="Find false positives">
    Normal samples expected **allow**; use optional `expected: allow | block` for a direct signal.
  </Step>
  <Step title="Find gaps">
    Restricted samples expected **block**; inspect final checked content and executed checks.
  </Step>
  <Step title="Know the limits">
    Preview generates no answer and runs no tool, but model reviews are real calls; it validates
    rules, not live authorization, upstream semantics, or SSE delivery.
  </Step>
</Steps>

Open **Organization Settings → Rules → Enforce** and use a rule's **Test** button.

## Trace evidence

| Event                | Facts                                                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provon.guard.check` | Execution kind (`immediate`/`model`), status (`checked`/`not_evaluated`/`error`), outcome, duration, cached, fixed reason, policy id, RFC 6901 positions. |
| `provon.guard.match` | Plugin id, action, direction, optional category, metric, observed value, limit, would-action.                                                             |

Records are bounded and carry no raw sample/policy/replacement. Incremental streaming passes are
sampled once per rule and direction; one request emits at most one decision event per rule, and the
first blocking decision intercepts. Every enabled rule retains matching requests as trace
evidence; guardrail hits remain trace evidence only and never create review artifacts.
`guardrails.evidenceCapture` keeps only supporting
toggles for failed exchanges and model-review child spans; see
[model request capture](../tracing/production.md#model-request-capture-rules).

## Block contract

An enforced block returns `409`:

```json
{
  "error": {
    "message": "Provon Gateway blocked this exchange because a guardrail was triggered.",
    "type": "provon_gateway_guard",
    "code": "PROVON_GATEWAY_GUARD_TRIGGERED",
    "param": null,
    "retryable": false,
    "details": {
      "pluginId": "provon.guard.secret-leak",
      "action": "block",
      "direction": "input",
      "category": "openai_api_key",
      "decisions": [
        {
          "pluginId": "provon.guard.secret-leak",
          "action": "block",
          "direction": "input",
          "category": "openai_api_key",
          "metric": "secret_match_count",
          "value": 1,
          "limit": 0,
          "reason": "semantic_flagged"
        }
      ]
    }
  }
}
```

`details.decisions` lists every decision in evaluation order, capped at 20, with enums and numeric
measurements only — never matched text or model free text. Semantic matches put the policy id in
`details.category` and the checker reason in decision `reason`.

```text
x-provon-guard-triggered: true
x-provon-guard-plugin-id
x-provon-guard-action
x-provon-request-id
```

A block discovered after streaming starts cannot be a clean `409`; the runtime terminates the
stream. Segment buffering is zero-leak; chunk mode interrupts at first match and cannot retract
bytes. Do not retry the same payload — change the request or policy.

## Rewrite signal contract

Successful (`2xx`) non-streaming responses and pre-delivery input rewrites carry:

```text
x-provon-guard-modified: true
x-provon-guard-redaction-count: 2
```

Count = distinct values replaced (repeated occurrences count once); omitted when no redaction.
Incremental output rewrites cannot set final counts after headers commit — results go to trace
events. Blocked responses never carry these headers; audit never rewrites bytes.

## Performance and validation

| Mechanism          | Effect                                                                             |
| ------------------ | ---------------------------------------------------------------------------------- |
| Verdict cache      | Bounded LRU/TTL keyed by content hash; prompts/policy never cached.                |
| Parallel checks    | Opt-in slow input checkers run alongside upstream; blocking verdict still wins.    |
| Layered escalation | Local rules settle clear cases; only suspicious/policy content spends model calls. |
| Detached audits    | Non-blocking model audits never gate delivery.                                     |

Unsupported action pairs and unrecognized actions are rejected `400` at write, never downgraded to
audit. Disabled draft config stays unvalidated until re-enabled.

## Rollout layers

Each layer can admit a request a later layer blocks: application authz → restricted API keys
(project-scoped or organization keys) and rotation → API-key usage limits → guardrails → provider keys/model mappings restricted to
approved targets → trace capture. A request can pass usage policy and be guard-blocked, or pass both
and fail provider auth/upstream execution.

## Security guidance

Use Provon API keys for workloads (never provider keys), one per environment/boundary; keep
secrets and unnecessary PII out of prompts/headers; use specific model mappings for strict provider
allowlists; treat header overrides and custom upstream URLs as privileged; review key/rule changes
as production policy; apply telemetry retention to prompts, responses, and tool arguments.
