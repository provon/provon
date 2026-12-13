---
description: 'Guardrails inspect prompts, tool calls, and streamed responses across the Guard API, SDKs, agent hooks, and server-side model reviews, then audit, rewrite, or block supported conditions.'
updated: 2026-12-09
---

# AI Guardrails

Guardrails inspect the prompts, tool calls, and model output included in evaluations through the
[guard decision API](../api/guardrail-evaluation.md), the [SDKs](../connect/sdks.md), or
[agent hooks](../connect/agent-hooks.md), and model-backed checks run server-side with a model
configured in Workbench **Settings → Models**. They audit, rewrite, or block supported conditions.
The built-in rules run in the engine's fixed evaluation order, optionally overridden by an
explicit priority.

> **Start with one rule.** The fastest path is the deterministic **Custom policy terms** rule: add a
> term, set action **Block** and mode **Enforce**, then test a sample. It needs no model provider
> key. The [Quickstart](../get-started/quickstart.md) walks through it; the
> [rule catalog](./rules.md) lists every rule and parameter.

Guardrails govern the tool-execution boundary for guard API/SDK calls and Claude Code, Codex,
Cursor, OpenCode, Pi, or DeepSeek Harness sessions with PreToolUse decisions, and the same engine
evaluates model content for server-side model-backed checks. Hooks and the guard API evaluate the
pre-execution tool-call subset — denylist, PII, secret leak, word list, and semantic policy; rules
that need a request body or complete model output run only on evaluations that include the full
payload. Guardrails do not grant permissions, execute tools, or prove that an agent completed its
task.
Application authorization stays in your application and its execution layer; task-level diagnosis
lives in [Findings](../findings/index.md).

## What are guardrails in AI?

Guardrails are runtime checks on the content that crosses a model or tool boundary. They can
inspect the input before the model sees it, the output before the client receives it, and tool
calls or results before execution or return. A rule decides whether to record, rewrite, or block
the exchange.

Guardrails complement authorization. Authorization decides who may call a model or tool; guardrails
decide whether this specific content is acceptable. A passing check is not proof that the task
succeeded.

## Where rules run

```mermaid
flowchart LR
  App[Application or agent] --> Input[Input rail]
  Input --> Model[Upstream model provider]
  Model --> Output[Output rail]
  Output --> Client[Client response]
  Tool[Tool call or result] --> ToolRail[Tool rail]
  ToolRail --> Model
```

| Insertion point | Inspects                                                   | Typical rules                                                |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------ |
| **Input rail**  | Decoded request messages, context, and declared tool calls | PII, secrets, injection, budgets, denylist                   |
| **Tool rail**   | Tool calls before execution and untrusted tool results     | Denylist, duplicate calls, error loops, result injection     |
| **Output rail** | Candidate text, tool-call arguments, and SSE stream chunks | Schema validation, content safety, prompt leakage, redaction |

The input evaluator owns evaluation order, re-scans the rewritten sample after every transform, and
runs a single ordered blocking gate. The output side adds a chunk scanner with carry windows for
streaming responses and a buffered segment path when a rule needs the complete answer.

### Framework guardrails vs. centralized guardrails

Framework-level guardrails, such as the integrations shipped with LangChain, run inside your
application process. They depend on the application calling them, and they only cover the code path
that uses that framework.

A centralized guardrail service evaluates every call your integrations send to the Guard API or
hooks, including clients you do not control, and records the decision with the request. The two can
coexist: framework checks can validate application-specific objects before a request is built, while
Provon enforces a consistent policy across clients and providers. They are not the same control,
and neither replaces authorization.

## Modes and actions

Every rule sits inside one project-wide mode:

| Mode        | Behavior                                            |
| ----------- | --------------------------------------------------- |
| **Off**     | Do not evaluate guardrails                          |
| **Audit**   | Record the match and allow the exchange             |
| **Enforce** | Apply the configured action for each triggered rule |

A rule supports only the actions it can execute; invalid pairs are rejected with `400` when settings
are written, not reinterpreted at request time.

| Action        | Runtime behavior                                                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Audit**     | Record only; do not change the request or response                                                                                      |
| **Block**     | Reject the exchange with HTTP `409`, or terminate an in-progress stream when the match is only known after delivery started             |
| **Transform** | Redact supported sensitive content, or rewrite the request to lower a supported limit (for example capping requested completion tokens) |

Start new rules in **Audit** against representative traffic. Audit records the action Enforce would
have taken as `provon.guard.would_action`, so false positives can be reviewed before any traffic is
blocked.

## How evaluation is layered

Rules deliberately mix free local checks with bounded model calls:

1. **Deterministic first.** Regex, similarity, schema, and counter rules run locally with no network
   cost and settle clear cases immediately.
2. **Escalate the borderline.** Injection heuristics emit a high-confidence block verdict or a
   suspicious verdict; only suspicious input is escalated to a model checker.
3. **Bound the model path.** Checker calls have timeouts, context and output caps, content-hash
   verdict caching, and an explicit fail-open or fail-closed choice per policy.
4. **Record everything.** Each check emits a bounded execution record and each match a decision with
   category, action, duration, and field position — never the inspected text.

Slow input checkers can run in parallel with the upstream call when parallel checks are enabled, and
repeated verdicts are served from a bounded LRU/TTL cache keyed by content hash. See
[Testing and observability](./testing-and-observability.md) for the evidence model.

## Rule families

The catalog rules group into families:

| Family           | Deep dive                                             |
| ---------------- | ----------------------------------------------------- |
| Sensitive data   | [Sensitive data](./sensitive-data.md)                 |
| Prompt safety    | [Prompt safety](./prompt-safety.md)                   |
| Tool governance  | [Tool governance](./tool-governance.md)               |
| Semantic policy  | [Semantic and output rules](./semantic-and-output.md) |
| Output contracts | [Semantic and output rules](./semantic-and-output.md) |
| Context budgets  | [Semantic and output rules](./semantic-and-output.md) |

The full plugin-id, direction, and action matrix is in the [rule catalog](./rules.md).

## Boundaries

- Guardrails only control the boundaries you connect. Direct model calls that bypass a connected
  integration skip these rules; tool execution outside an installed hook bypasses hook rules.
- A pass is not proof the task succeeded; it means no configured rule matched this exchange.
- Rules inspect model-call content. Execution-layer permission decisions and credential handling
  remain separate from guardrail matching.
- Model-backed rules call the checker through the server-side model invocation path, which does not
  re-enter guardrails, so a checker can never recurse into another checker.
- Match evidence stores categories, hashes, and measurements. Raw prompts, policy text, and
  replacement values are never persisted as guardrail evidence.
- Provon is an enforcement engine, not a policy authority. Rule sets, category allowlists, term
  lists, and written policies are operator-owned configuration; the package ships no term list and
  no mandatory content stance. See [Policy ownership and neutrality](./prompt-safety.md#policy-ownership-and-neutrality).

## Task map

| Want to                                                          | Go to                                                                                                             |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Start from a template, import, or export a guardrail profile     | Workbench **Guardrails → Templates / Import / Export**                                                            |
| Browse every plugin id, direction, and supported action          | [Rule catalog](./rules.md)                                                                                        |
| Redact PII or secrets, choose a redaction mode                   | [Sensitive data](./sensitive-data.md)                                                                             |
| Stop prompt injection and enforce your content policies          | [Prompt safety](./prompt-safety.md)                                                                               |
| Govern agent tools and untrusted tool results                    | [Tool governance](./tool-governance.md)                                                                           |
| Write natural-language policies or validate output schemas       | [Semantic and output rules](./semantic-and-output.md)                                                             |
| Choose which decisions are retained as trace evidence            | Workbench **Guardrails → Capture**, or [Testing and observability](./testing-and-observability.md#trace-evidence) |
| Dry-run rules, read trace evidence, or handle the block contract | [Testing and observability](./testing-and-observability.md)                                                       |
| Cap token or context budgets                                     | [Semantic and output rules](./semantic-and-output.md)                                                             |

## Next steps

1. Apply a template or add rules individually from the Workbench **Guardrails** page. Templates
   replace the current profile and start in **Audit**.
2. Review the [rule catalog](./rules.md) and pick the families that match your risk model.
3. Inspect matches in the Workbench, then switch individual rules to **Enforce** once false
   positives are understood, and verify clients handle the
   [`409` block contract](./testing-and-observability.md#block-contract).
4. Export the profile from the Workbench to version it, move it between projects, or re-import it
   through **Guardrails → Templates / Import**.
