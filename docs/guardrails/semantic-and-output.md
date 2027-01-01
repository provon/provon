---
description: Natural-language semantic policies, JSON Schema output validation, and input/token/history budget rules — fields, bounds, enforcement semantics, and streaming behavior.
updated: 2026-12-31
---

# Semantic, output, and budget rules

Rules needing the whole candidate or full request shape: natural-language policies, output
contracts, and context budgets.

## Semantic policy

`provon.guard.semantic` runs input/output/both, audit/block. Its `policies[]` array holds
independent natural-language policies, each with its own model, directions, categories, and failure
choice.

```mermaid
flowchart LR
  S["Candidate + context"] --> P["Match policies"]
  P --> TP{"toolPatterns match?"}
  TP -->|"no"| SK["Skip checker"]
  TP -->|"yes"| M["Model verdict"]
  M --> G{"Audit or enforce?"}
  G -->|"audit"| R["Record + pass"]
  G -->|"block/failure/oversize"| X["Reject/hold"]
```

| Field            | Purpose                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `id`             | Unique non-empty policy id; stored as match category.                                                                           |
| `action`         | `audit`/`block`; `transform` rejected `400` (whole candidate required).                                                         |
| `model`          | Text/decision route from **Organization Settings → Models**; unset = Auto Router; checker calls skip guardrails.                |
| `policy`         | Admin-written policy text handed to the checker verbatim.                                                                       |
| `directions`     | `input`, `output`, or both (default both).                                                                                      |
| `categories`     | Closed category list for the checker.                                                                                           |
| `toolPatterns`   | `*` globs matched case-insensitively against tool names; empty checks every call. Tool-only scope; text reviews never narrowed. |
| `onCheckerError` | `closed` (default) blocks on failure; `open` records and allows.                                                                |

Off mode = empty policy list, plugin no-ops. A non-empty array is required in audit/enforce; other
structural faults fail the write with `semantic_misconfigured`. Text models get a JSON verdict
prompt; decision models get typed `choice` questions projected into the same contract.

**Payload bounds**

| Bound                    | Default  | Meaning                                      |
| ------------------------ | -------- | -------------------------------------------- |
| `maxSegmentBytes`        | `262144` | Hard cap on buffered wire bytes per segment. |
| `maxSegmentDurationMs`   | `30000`  | Wall-clock buffering cap.                    |
| `checkerTimeoutMs`       | `15000`  | Abortable checker timeout.                   |
| `maxContextChars`        | `12000`  | Context truncation length.                   |
| `maxCheckerOutputTokens` | `512`    | Checker output cap.                          |

With a declared model context window, the effective budget is the smaller of admin cap and
window-derived budget.

**What the checker sees / enforcement:** only current output text and call arguments plus assembled
context; system/developer instructions and every user message stay whole, and the budget trims
older assistant actions/results/tool names oldest-first (counts on evidence, never content). Audit
passes and merges into the span. Enforce buffers output segments until verdict; caps bound the
checker payload, never delivered bytes. Checker failure/timeout/oversize rejects in Enforce;
buffer-cap failures always block (stream already cancelled). A rejection does not ban the session;
the next request is fresh. Supported shapes: chat completions, responses, messages — unsupported
shapes return `409` in Enforce rather than passing unchecked; upstream non-2xx passes unchanged with
fixed evidence. Evidence carries reason, bytes, duration, trim counts — no text/policy.

## Structured output

`provon.guard.structured-output` is output-only, audit/block, no rewrite or retry. Validates against
request-declared JSON Schema at Chat Completions `response_format.json_schema.schema`, Responses
`text.format.schema`, Messages `output_config.format.schema`. No schema → `not_evaluated`.
Enforcement holds delivery until the full response validates; audits inspect a bounded background
copy. Same bounds/rules as [tool arguments](./tool-governance.md#tool-argument-validation):
32 KiB/512 nodes/depth 32 schemas; 10,000 nodes/depth 32 values; no coercion; no remote refs;
`schema_unavailable` for invalid schemas.

## Context budgets

| Plugin id                             | Rule                   | Purpose                                             |
| ------------------------------------- | ---------------------- | --------------------------------------------------- |
| `provon.guard.message-history-size`   | Conversation footprint | Cap message count, tool calls, tool-definition size |
| `provon.guard.estimated-input-tokens` | Prompt token budget    | Block over estimated input tokens                   |
| `provon.guard.max-completion-tokens`  | Response token budget  | Audit, cap, or block requested completion tokens    |

Input tokens are estimates; API-key token policies do their own admission reservation and settle
against provider-reported usage — complementary, not replacements. `max-completion-tokens` is the
only budget rule with **Transform**, rewriting the completion parameter to the cap. Hard resource
ceilings and rate/spend budgets belong under **Organization Settings → API keys → Limits**; see
[API keys CLI](../cli/api-keys.md#usage-policies).
