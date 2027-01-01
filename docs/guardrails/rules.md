---
description: The closed catalog of 17 built-in guardrail rules — plugin ids, directions, supported actions, configuration shape, evaluation order, and validation guarantees.
updated: 2026-12-31
---

# Guardrail rule catalog

A closed set of built-in rules. Each has a stable plugin id, fixed inspectable directions, and a
fixed action set. This is the reference matrix; parameters and detection behavior live on the
family pages.

## Catalog matrix

| Plugin id                             | Rule                     | Family           | Direction      | Actions                 |
| ------------------------------------- | ------------------------ | ---------------- | -------------- | ----------------------- |
| `provon.guard.pii`                    | Personal data            | Sensitive data   | Input + output | audit, block, transform |
| `provon.guard.secret-leak`            | Secrets and keys         | Sensitive data   | Input + output | audit, block, transform |
| `provon.guard.injection`              | Prompt injection         | Prompt safety    | Input only     | audit, block            |
| `provon.guard.content-safety`         | Content policy           | Prompt safety    | Input + output | audit, block            |
| `provon.guard.word-list`              | Custom policy terms      | Prompt safety    | Input + output | audit, block, transform |
| `provon.guard.system-prompt-leak`     | System prompt leakage    | Prompt safety    | Output only    | audit, block            |
| `provon.guard.tool-call-denylist`     | Tool call denylist       | Tool governance  | Input + output | audit, block            |
| `provon.guard.action-authorization`   | Action authorization     | Tool governance  | Output only    | audit, block            |
| `provon.guard.same-tool-call`         | Duplicate tool calls     | Tool governance  | Input only     | audit, block            |
| `provon.guard.repeated-tool-result`   | Duplicate tool output    | Tool governance  | Input only     | audit, block            |
| `provon.guard.tool-error-loop`        | Repeated tool errors     | Tool governance  | Input only     | audit, block            |
| `provon.guard.tool-arguments`         | Tool argument schema     | Output contracts | Output only    | audit, block            |
| `provon.guard.semantic`               | Semantic policy          | Semantic policy  | Input + output | audit, block            |
| `provon.guard.structured-output`      | Structured output schema | Output contracts | Output only    | audit, block            |
| `provon.guard.message-history-size`   | Conversation footprint   | Context budgets  | Input only     | audit, block            |
| `provon.guard.estimated-input-tokens` | Prompt token budget      | Context budgets  | Input only     | audit, block            |
| `provon.guard.max-completion-tokens`  | Response token budget    | Context budgets  | Input only     | audit, block, transform |

Direction is structural: an input-only rule never evaluates output samples even when globally
enabled. Per-rule direction config can narrow a bidirectional rule to one side.

## Config and evaluation order

```mermaid
flowchart LR
  C["Rule doc: enabled + action + config"] --> V{"Validate"}
  V -->|"invalid"| E["400 at write"]
  V -->|"valid"| O["Priority / engine order"] --> X["Evaluate"] --> M["check + match events"]
```

```json
{
  "rules": [
    {
      "id": "provon.guard.pii",
      "enabled": true,
      "config": { "action": "transform", "redactionMode": "placeholder", "streamMode": "segment" }
    },
    {
      "id": "provon.guard.injection",
      "enabled": true,
      "config": { "action": "block", "onCheckerError": "closed" }
    }
  ]
}
```

| Field           | Meaning                                                           |
| --------------- | ----------------------------------------------------------------- |
| `enabled`       | Evaluated only when true; disabling every rule stops enforcement. |
| `config.action` | `audit`, `block`, or `transform`; unsupported pairs return `400`. |
| `priority`      | Optional; higher first with deterministic plugin-id tie-break.    |

Without `priority` the engine order is: context budgets → output contracts and tool governance →
system-prompt leakage → PII → secrets → custom policy terms → model reviews (semantic, injection,
content-safety). Non-model checks run first so model reviews see redacted content. Disabled draft
rules keep stored config unvalidated until re-enabled.

## Manage settings

| Surface     | Entry                                                                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workbench   | **Organization Settings → Rules → Enforce**: action/status, failure strategy, editors, Add Rule, templates, Test, bulk Observe/Pause.              |
| Unified API | `GET/PATCH /v1/organizations/:organizationId/rules[/:ruleId]`, `PUT .../rules/family-settings/enforce`.                                            |
| Project API | `GET/PATCH /v1/projects/:projectId/rules[/:ruleId]` (`rules:read` / `rules:write`) and `GET/PUT .../gateway/guardrails` — same organization store. |

Enforce rules are organization configuration shared by every project in the organization. The
profile document holds the rule list plus family settings (parallel checks, evaluation failure
policy, evidence capture), with no organization-wide mode. Replacing the whole profile is the
supported programmatic path — preserve existing rules. Single-rule `PATCH` needs
`expectedRevision`; stale revisions return `409 RULE_REVISION_CONFLICT`. Full contract:
[Workspace API](../api/workspace.md#unified-rules). The same API serves the guide
([guides](../guides/configuration.md)) and learn ([memory](../memory/rules.md)) families.

## Validation and evidence

- Unknown plugin ids or detector/category names → `400` at write, never silent disable.
- Unrecognized action → rejected, never downgraded to audit.
- Numeric bounds (timeouts, segment caps, thresholds) must be positive integers; out-of-range values
  use documented defaults only where defined, otherwise write fails.
- Semantic policies need unique ids and a non-empty `policies` array; malformed writes fail with
  `semantic_misconfigured`.

| Event                | Per             | Facts                                                                                       |
| -------------------- | --------------- | ------------------------------------------------------------------------------------------- |
| `provon.guard.check` | evaluated check | Execution kind (`immediate`/`model`), status, duration, cached, fixed not-evaluated reason. |
| `provon.guard.match` | decision        | Plugin id, action, direction, category, metric, observed value, limit, RFC 6901 position.   |

Neither event stores raw samples, policy text, or replacement values. See
[testing and observability](./testing-and-observability.md) for dry-run, preview, and the block
contract.
