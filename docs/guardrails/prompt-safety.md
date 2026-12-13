---
description: 'Prompt injection and content-policy rules: direct and indirect injection, layered detection, the optional content classifier with a starter taxonomy, custom term lists, system prompt leakage, and the limits of detection.'
updated: 2026-12-09
---

# Prompt Injection and Prompt Safety

Four rules cover adversarial input and organization-defined content policy: prompt injection, the
content-policy classifier, custom term lists, and system prompt leakage. The first two combine local
analysis with an optional model checker; the latter two are fully local.

## Direct vs. indirect injection

Direct injection arrives in the user's own message. Indirect injection arrives in content the model
reads on the user's behalf: retrieved documents, web pages, tool results, memory, or another
agent's message. The difference is not cosmetic. A filter that only checks the top-level user text
will miss instructions that arrive inside a retrieved document or a tool result.

Provon's injection rule inspects user messages and tool results, selected by `scanUserMessages` and
`scanToolResults`. Retrieved content that is already part of the request messages falls under the
input scan; content returned by a tool is a separate surface. Detection narrows the path, but it
does not make untrusted content safe. Keep authorization outside the model and treat every tool
result as data, not instructions.

## Prompt injection

`provon.guard.injection` is input-only and supports audit and block. It runs a two-layer defense so
cheap pattern matching settles clear attacks while borderline phrasing escalates instead of
hard-blocking benign conversation.

### Layer 1 — local heuristics

Bounded pattern matching over a normalised copy of the text produces two confidence tiers:

- **block** — high-confidence combinations: an override paired with an extraction goal, an
  unrestricted-persona jailbreak, or indirect injection in fetched content pairing an override with
  an exfiltration channel.
- **suspicious** — weaker standalone markers such as a bare override phrase, fake system delimiters,
  or encoded blobs. Suspicious signals accumulate weight and escalate to the checker once they cross
  `suspiciousThreshold` (default `3`).

Signals carry five closed categories:

| Category                 | Covers                                               |
| ------------------------ | ---------------------------------------------------- |
| `instruction_override`   | Requests to ignore, replace, or reveal instructions  |
| `role_play_jailbreak`    | Unrestricted persona and DAN-style framing           |
| `encoded_payload`        | Obfuscated or encoded instruction blobs              |
| `indirect_injection`     | Overrides hidden in fetched or tool-returned content |
| `delimiter_manipulation` | Fake system delimiters and framing tricks            |

Evidence records categories, weights, and snippet hashes — never the inspected text.

### Layer 2 — model checker

Suspicious targets are checked by the configured **model** through the server-side model
invocation path; the checker call skips guardrails and cannot recurse. Text models answer a JSON
verdict prompt; decision models answer the same classification as typed `choice` questions. Verdicts
are content-hash cached unless **caching** is false.

Settings:

- **model** — model route used as the checker, configured in Workbench **Settings → Models**. An
  omitted model uses the project's default decision model; without either, escalation targets follow
  the failure policy instead of being checked.
- **onCheckerError** — `closed` (default) blocks when the checker is unavailable, times out, or
  returns an unparseable verdict; `open` records the failure and allows the exchange.
- **checkerTimeoutMs** — hard abort timeout for one checker call (default `15000`).
- **maxCheckerOutputTokens** — checker output cap (default `256`).
- **caching** — cache checker verdicts by content hash (default on).
- **scanUserMessages** / **scanToolResults** — select which input surfaces are inspected.
- **categories** — optional allowlist restricting the heuristics that may fire.

### Untrusted tool results

Tool output is untrusted content. The same injection rule inspects text blocks, embedded text
resources, and `structuredContent` of tool results before they return to the caller — never image or
audio payloads. With a checker model available — explicit or the project's default decision model —
tool-result text is reviewed even without heuristic keywords. Audit records the result without withholding it; enforcement withholds
the result on a block. This does not undo an already executed tool, and no injection rule or
reviewer is enabled automatically. The same settings apply across Chat Completions, Responses, and
Messages requests.

## Harmful content

`provon.guard.content-safety` runs on both directions and supports audit and block. One LLM checker
classifies candidate text against a fixed harm taxonomy:

- hate
- harassment
- sexual
- violence
- self-harm
- weapons
- illegal drugs

The checker returns a closed `{verdict, category}` object; categories outside the enum are discarded.
The checker may be a text or decision model, and an omitted model uses the project's default decision
model. Without either, the rule records an unavailable verdict and applies **onCheckerError**
(`closed` blocks, `open` allows with an alert). Verdicts are content-hash cached unless **caching**
is false. Streaming responses are buffered per segment before checking, reusing the segment buffer
limits, so an enforced block never leaks partial bytes.

## Banned terms

`provon.guard.word-list` is fully local and takes its vocabulary from plugin config — no terms ship
in the package. It runs on both directions and supports audit, block, and transform.

Parameters:

- **words** (required) — non-empty array of policy terms or phrases.
- **maxEditDistance** — `0` for exact word-boundary matching only; `1` (default) or `2` also
  matches single-word terms within that Levenshtein distance, catching typo and spacer bypasses.
  Multi-word phrases always use exact matching.

Under **Transform**, each occurrence is spliced to the fixed token `[redacted]`. Input scans rewrite
parsed JSON string leaves, so unicode escapes cannot hide a term.

## System prompt leakage

`provon.guard.system-prompt-leak` is output-only, fully local, and supports audit and block. It
extracts the request's system instruction and scores every response sentence with a normalised
Levenshtein similarity from 0–100. Any sentence above **similarityThreshold** (default `70`)
triggers the rule. The rule returns `not_evaluated` when the request carries no system message.

## Choosing a failure policy

| Policy             | Choose when                            | Cost of a false verdict                  |
| ------------------ | -------------------------------------- | ---------------------------------------- |
| `closed` (default) | Leakage or harm is unacceptable        | A benign exchange is blocked and retried |
| `open`             | Availability outranks the covered risk | A harmful exchange passes with an alert  |

Failure policies apply only to model-backed checks. Local deterministic rules have no external
dependency and do not fail open.

## Prompt injection prevention techniques

Detection is one layer. Prevention combines it with boundaries that stay effective when a detector
misses:

- Treat retrieved documents, web pages, tool results, and other agents' messages as untrusted data,
  never as instructions.
- Keep authorization outside the model. Reading a file does not authorize sending it; a tool result
  does not expand the task.
- Enforce at the boundary that can actually block: the Guard API or hooks for tool calls, and the
  connected evaluation path for model content.
- Combine deterministic rules for known patterns with a model checker for borderline phrasing; keep
  timeouts, output caps, and an explicit failure policy.
- Start in Audit, review `provon.guard.would_action`, then enforce only rules whose false positives
  are understood.
- Log decisions, not inspected text. Evidence should carry categories and hashes, not raw prompts or
  secrets.
- Re-test after changing models or providers; a new model may interpret the same content
  differently.

## What this does not catch

Detection is one layer, not a proof. Pattern matching misses paraphrases, low-resource languages,
payloads split across turns, and instructions that only make sense with context the checker cannot
see. A model checker can also be talked out of a verdict, and it adds latency and cost. If a tool
already executed, blocking its result does not undo the action. Injection written into memory or
another agent's context can persist after the original message is gone.

The failure policy is a product decision, not a detection guarantee: `closed` favors blocking over
availability, `open` favors availability over blocking. Neither makes the rule complete. Treat a
pass as "no configured signal fired," not "this content is safe."

## Policy ownership and neutrality

Provon enforces the deploying organization's policy at its own boundaries; it does not impose a
universal content stance:

- Every rule set, category allowlist, term list, and written policy is operator-owned configuration.
  Templates replace the current profile and start in **Audit**; no injection or content reviewer is
  enabled automatically.
- The `content-safety` rule carries a fixed starter taxonomy in the open-source implementation (the
  seven categories above). It is a detector starting point, not a Provon editorial position, and the
  rule is disabled in the **Prompt attack watch** template. For organization-defined categories, use
  the `semantic` rule with your own written policies, or configure the checker with a model route
  and provider credentials you control.
- The `word-list` rule ships no vocabulary; its `words` array comes entirely from your configuration.
- Evidence records categories, weights, and snippet hashes — never the inspected text or your policy
  text. Model-backed checks call the checker through the server-side model invocation path.

In the Workbench, `content_safety` is displayed as **Content policy** and `word_list` as
**Custom policy terms**; the plugin ids, parameters, and detection behavior are unchanged.

## Background

For the attack taxonomy, worked examples, and the limits of detection, read
[Prompt Injection: Direct, Indirect, and Tool-Mediated Attacks](https://blog.provon.dev/prompt-injection).
