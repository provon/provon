---
description: Prompt injection, content-policy classification, custom banned terms, and system-prompt leakage rules — layered local heuristics plus optional model review, failure policy, and detection limits.
updated: 2026-12-19
---

# Prompt safety

Four rules cover adversarial input and organization-defined policy:

| Plugin id                         | Rule                  | Direction      | Model?                |
| --------------------------------- | --------------------- | -------------- | --------------------- |
| `provon.guard.injection`          | Prompt injection      | Input          | Optional second layer |
| `provon.guard.content-safety`     | Content policy        | Input + output | One LLM checker       |
| `provon.guard.word-list`          | Custom policy terms   | Input + output | Fully local           |
| `provon.guard.system-prompt-leak` | System prompt leakage | Output only    | Fully local           |

## Direct vs indirect injection

Direct injection is in the user's own message. Indirect injection is in content the model reads on
the user's behalf — retrieved documents, web pages, tool results, memory, another agent's message.
A top-level-user-text filter misses the indirect form. The injection rule inspects user messages
and tool results via `scanUserMessages` / `scanToolResults`; retrieved content already in request
messages is the input scan, tool-returned content is a separate surface. Detection narrows the path
but does not make untrusted content safe: keep authorization outside the model and treat tool
results as data.

## Injection: two layers

```mermaid
flowchart TB
  T["User message / tool result"] --> N["Normalise + patterns"] --> H{"Heuristics"}
  H -->|"high-confidence combo"| B["Block"]
  H -->|"weight ≥ threshold"| M["Model checker"] --> P{"onCheckerError"}
  H -->|"no signal"| A["Allow"]
  P -->|"closed"| B
  P -->|"open"| A
```

**Layer 1 — local heuristics** over a normalised copy produce two tiers:

- `block` — override paired with an extraction goal; unrestricted-persona jailbreak; indirect
  injection in fetched content pairing an override with an exfiltration channel.
- `suspicious` — bare override phrase, fake system delimiters, encoded blobs; weight accumulates and
  escalates at `suspiciousThreshold` (default `3`).

| Category                 | Covers                                            |
| ------------------------ | ------------------------------------------------- |
| `instruction_override`   | Ignore/replace/reveal-instructions requests       |
| `role_play_jailbreak`    | Unrestricted persona and DAN-style framing        |
| `encoded_payload`        | Obfuscated/encoded instruction blobs              |
| `indirect_injection`     | Overrides hidden in fetched/tool-returned content |
| `delimiter_manipulation` | Fake system delimiters and framing tricks         |

**Layer 2 — model checker** runs through the server invocation path (skips guardrails, no
recursion). Text models get a JSON verdict prompt; decision models get typed `choice` questions.
Verdicts are content-hash cached unless `caching: false`.

| Setting                                | Default     | Meaning                                                                                                                                            |
| -------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                                | Auto Router | Checker route from **Organization Settings → Models**; when Auto Router or the pinned model is unavailable, escalation follows the failure policy. |
| `onCheckerError`                       | `closed`    | `closed` blocks on unavailable/timeout/unparseable; `open` records and allows.                                                                     |
| `checkerTimeoutMs`                     | `15000`     | Hard abort timeout per call.                                                                                                                       |
| `maxCheckerOutputTokens`               | `256`       | Checker output cap.                                                                                                                                |
| `caching`                              | `true`      | Content-hash verdict cache.                                                                                                                        |
| `scanUserMessages` / `scanToolResults` | —           | Select inspected surfaces.                                                                                                                         |
| `categories`                           | all         | Allowlist restricting firing heuristics.                                                                                                           |

### Untrusted tool results

The same rule inspects text blocks, embedded text resources, and `structuredContent` — never
image/audio payloads. With a checker available, tool-result text is reviewed even without keywords.
Audit records without withholding; enforcement withholds on block. This does not undo an executed
tool; no rule/reviewer is enabled automatically. Applies across Chat Completions, Responses, and
Messages.

## Content policy

`provon.guard.content-safety` (both directions, audit/block) classifies text with one LLM checker
against the fixed taxonomy: `hate`, `harassment`, `sexual`, `violence`, `self-harm`, `weapons`,
`illegal drugs`. It returns closed `{verdict, category}`; out-of-enum categories are discarded.
An omitted model routes through Auto Router; when the model is unavailable, an unavailable verdict
applies `onCheckerError`. Verdicts are cached unless disabled. Streaming is buffered per segment
(same limits), so enforced blocks never leak partial bytes.

## Custom terms

`provon.guard.word-list` is fully local, vocabulary from config only (no terms ship), both
directions, audit/block/transform.

| Parameter         | Default  | Meaning                                                                                                                                                 |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `words`           | required | Non-empty policy terms/phrases.                                                                                                                         |
| `maxEditDistance` | `1`      | `0` exact word-boundary only; `1`/`2` also match single-word terms within Levenshtein distance (typo/spacer bypasses). Multi-word phrases always exact. |

Transform splices each occurrence to the fixed token `[redacted]`; input scans rewrite parsed JSON
string leaves, so unicode escapes cannot hide terms.

## System prompt leakage

`provon.guard.system-prompt-leak` is output-only/local/audit+block. It extracts the request system
instruction and scores each response sentence with normalised Levenshtein similarity 0–100; any
sentence above `similarityThreshold` (default `70`) triggers. No system message →
`not_evaluated`.

## Failure policy

| Policy             | Choose when                | Cost of false verdict               |
| ------------------ | -------------------------- | ----------------------------------- |
| `closed` (default) | Leakage/harm unacceptable  | Benign exchange blocked and retried |
| `open`             | Availability outranks risk | Harmful exchange passes with alert  |

Only model-backed checks have a failure policy; deterministic rules have no external dependency
and never fail open.

## Prevention and limits

Detection is one layer. Combine it with: untrusted-data handling for all retrieved/tool/agent
content; authorization outside the model (reading ≠ sending; results don't expand the task);
enforcement at a blocking boundary; deterministic + model layers with timeouts/caps/policy; Audit
first via `provon.guard.would_action`; category/hash evidence instead of raw text; re-testing after
model/provider changes.

It misses paraphrases, low-resource languages, cross-turn payload splits, and context-dependent
instructions; checkers can be talked out of verdicts and add latency/cost. Blocking a result does
not undo execution; injection in memory/other agents can persist. A pass means "no configured
signal fired," not "safe."

## Policy ownership and neutrality

Provon enforces the deploying organization's policy with no universal content stance: rule sets,
allowlists, term lists, and policies are operator-owned; templates replace the profile and start in
**Audit**; no reviewer is auto-enabled. The open-source `content-safety` carries the seven-category
starter taxonomy — a starting point, not an editorial position — and is disabled in the **Prompt
attack watch** template; use `semantic` with your own policies or a controlled model route for
custom categories. `word-list` ships no vocabulary. Workbench labels: `content_safety` → **Content
policy**, `word_list` → **Custom policy terms**; ids/params/behavior unchanged.

Background and worked examples: [Prompt Injection: Direct, Indirect, and Tool-Mediated Attacks](https://blog.provon.dev/prompt-injection).
