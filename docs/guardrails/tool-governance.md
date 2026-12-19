---
description: Govern agent tool calls with wildcard denylists and argument conditions, duplicate/error-loop counters, output schema validation, and root-instruction action authorization.
updated: 2026-12-19
---

# Tool governance

Agent failures concentrate around tools: denied calls slipping through, repeated calls, error
loops, and untrusted results. Six rules cover tool behavior; all support audit/block and none
rewrite payloads.

```mermaid
flowchart TB
  C["Pending tool call"] --> D{"Denylist match?"}
  D -->|"yes"| B["Block / audit"]
  D -->|"no"| L{"Loop counters"}
  L -->|"repeat / error"| B
  L -->|"clean"| A{"action-authorization"}
  A -->|"p_deny ≥ 80"| B
  A -->|"40–79"| ASK["Ask"]
  A -->|"< 40"| OK["Allow"] --> R["Execute + result scan"]
```

## Rules

| Plugin id                           | Rule                  | Direction      | Purpose                                      |
| ----------------------------------- | --------------------- | -------------- | -------------------------------------------- |
| `provon.guard.tool-call-denylist`   | Tool call denylist    | Input + output | Block tool names and argument conditions     |
| `provon.guard.same-tool-call`       | Duplicate tool calls  | Input only     | Identical call repeated in bounded window    |
| `provon.guard.repeated-tool-result` | Duplicate tool output | Input only     | Same result consumed more than once          |
| `provon.guard.tool-error-loop`      | Repeated tool errors  | Input only     | Same tool path failing with stable signature |
| `provon.guard.tool-arguments`       | Tool argument schema  | Output only    | Arguments vs request tool definitions        |
| `provon.guard.action-authorization` | Action authorization  | Output only    | Call vs the user's actual instructions       |

## Tool call denylist

Matches a wildcard tool name plus optional argument-path conditions; **Block** denies, **Audit**
records, unmatched calls gain no restriction. Custom conditions are opt-in; new projects get only
the curated high-precision catastrophic-command baseline. A condition is tool pattern + optional
field path + operator + optional value + optional reason/category.

| Operator                    | Field match                                         |
| --------------------------- | --------------------------------------------------- |
| `exists` / `not_exists`     | Present-and-not-null / absent-or-null               |
| `eq` / `neq`                | Equals / does not equal value                       |
| `any_of` / `none_of`        | Equals any / no member of value list                |
| `gt` / `gte` / `lt` / `lte` | Numeric comparison                                  |
| `contains` / `not_contains` | Literal text containment                            |
| `starts_with` / `ends_with` | Literal boundary                                    |
| `shell_dangerous`           | Shell-structure catastrophic-command interpretation |

```text
tool pattern: shell_* · field: command · operator: contains
value: rm -rf · action: Block
```

String conditions are literal, not filesystem/SQL/URL authorization; resource enforcement stays in
the executing tool. `shell_dangerous` is the bounded structural exception behind the default
baseline. Invalid operators, missing values for value operators, and duplicate rule ids are rejected
at write time. No field matches the whole tool; a field evaluates that argument path.

## Loop detection

The three input-only counters inspect the bounded message window. They judge conversation shape,
not argument semantics — keep thresholds permissive enough for one retry after a transient failure.
Same call = name + arguments identical; repeated result = stalled plan; error loop = same path
failing with a stable error signature and no progress.

## Tool argument validation

`tool-arguments` validates generated arguments against `function.parameters`, `parameters`, or
`input_schema` on model-request and MCP paths carrying schemas. PreToolUse hooks do not receive
provider tool definitions, so this rule is outside the hook subset. An undeclared tool name is
flagged when schema-bearing definitions exist.

- No schemas → `not_evaluated`, not an imposed format.
- JSON values never coerced; unknown properties never silently removed.
- Schemas ≤ 32 KiB / 512 nodes / depth 32; values ≤ 10,000 nodes / depth 32.
- Local acyclic `$ref` only; remote/recursive refs, runtime regexes, unsupported drafts rejected —
  never fetched or weakened.
- Invalid/unsupported schema → `schema_unavailable`: Block under enforcement, Audit otherwise.
- Validates the model-generated call, not the tool server's acceptance.

## Action authorization

`action-authorization` reviews a pending call against the user's actual instructions on the
agent-hook boundary, consuming the [Guardrail Evaluation API](../api/guardrail-evaluation.md)
evidence envelope.

- Only root-user instructions authorize. Tool output, project instructions, execution posture,
  workspace facts, and provenance never do.
- Calibrated `p_deny`: **deny at ≥ 80**, **ask at 40–79**, allow below 40.
- Truncated evidence cannot establish authorization → `ask`, never allow.
- Compaction with no visible root instruction leaves authorization unknown: low-risk keeps allow;
  higher-risk becomes `ask`. A visible root instruction is reviewed normally.
- Ships as `audit`, recording `would_block` / `would_ask` without changing host decisions until
  switched to `block`.

## Where checks run and excessive agency

| Path        | Denylist timing                                                                         |
| ----------- | --------------------------------------------------------------------------------------- |
| Agent hooks | Before a local tool call executes                                                       |
| Model path  | Before generated calls are delivered; complete calls buffered when enforcement requires |

History checks are not execution-time checks; denylists never grant access and cannot widen
execution permissions. Connected tool layers may add transport scans for argument size, smuggled
credential keys, and output bounds.

Excessive agency (OWASP LLM06) is an authorization problem prompt instructions cannot fix: give the
agent only task-scoped tools/arguments, separate read/write, require approval for destructive
actions, allowlist discoverable tools, and treat denylist/schema rules as defense-in-depth rather
than least privilege. Record decisions so unexpected actions trace to the permission that allowed
them. Untrusted results are scanned by the injection rule — see
[prompt safety](./prompt-safety.md#untrusted-tool-results).
