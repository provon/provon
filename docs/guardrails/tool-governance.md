---
description: 'Tool governance rules bound which tools an agent may call, block dangerous arguments, and catch duplicate calls and error loops.'
updated: 2026-12-03
---

# Tool Governance Rules

Agent failures concentrate around tools: denied calls slipping through, the same call repeated,
error loops, and untrusted content returned by external systems. Four input-side rules plus one
output-side schema rule govern tool behavior on the model-call path.

## Rule overview

| Plugin id                           | Rule                  | Direction        | Purpose                                                                 |
| ----------------------------------- | --------------------- | ---------------- | ----------------------------------------------------------------------- |
| `provon.guard.tool-call-denylist`   | Tool call denylist    | Input and output | Block configured tool names and argument conditions                     |
| `provon.guard.same-tool-call`       | Duplicate tool calls  | Input only       | Detect the same tool call repeated in a bounded message window          |
| `provon.guard.repeated-tool-result` | Duplicate tool output | Input only       | Detect repeated consumption of the same tool result                     |
| `provon.guard.tool-error-loop`      | Repeated tool errors  | Input only       | Detect repeated failures on the same tool path                          |
| `provon.guard.tool-arguments`       | Tool argument schema  | Output only      | Validate generated tool-call arguments against request tool definitions |

All five support audit and block; none rewrite payloads.

## Tool call denylist

A denylist rule matches a wildcard tool name and optional argument-path conditions. A match is
denied under **Block**, recorded under **Audit**, and an unmatched call gains no additional
restriction. Custom deny conditions are opt-in; newly provisioned projects receive only the
curated high-precision catastrophic-command baseline.

Each condition matches:

- a tool-name pattern;
- an optional argument field path;
- an operator;
- an optional comparison value;
- an optional reason and category.

### Operators

| Operator                    | Matches when the field…                              |
| --------------------------- | ---------------------------------------------------- |
| `exists`                    | is present and not null                              |
| `not_exists`                | is absent or null                                    |
| `eq` / `neq`                | equals (or does not equal) the value                 |
| `any_of`                    | equals any member of the value list                  |
| `none_of`                   | equals no member of the value list                   |
| `gt`/`gte`/`lt`/`lte`       | compares numerically                                 |
| `contains` / `not_contains` | contains the literal text                            |
| `starts_with` / `ends_with` | matches a literal boundary                           |
| `shell_dangerous`           | interprets shell structure for catastrophic commands |

Example intent:

```text
tool pattern: shell_*
field:        command
operator:     contains
value:        rm -rf
action:       Block
```

String conditions are literal matches, not filesystem path, SQL, or URL semantic authorization;
resource-specific enforcement remains with the executing tool. `shell_dangerous` is the bounded
structural exception used by the default baseline. Invalid operators, missing comparison values
for value-based operators, and duplicate rule identifiers are rejected at settings write time
rather than silently ignored. A rule without a field matches the entire tool; with a field it
evaluates that argument path.

## Loop and duplicate detection

The three loop rules are input-only counters over the message window:

- **Same tool call** — the identical tool call (name plus arguments) repeats within the bounded
  window.
- **Repeated tool result** — the agent consumes the same tool result more than once, a common sign
  of a stalled plan.
- **Tool error loop** — the same tool path fails repeatedly, producing a stable error signature
  instead of progress.

Use them to catch runaway agents before token spend compounds. They audit the shape of the
conversation, not the semantics of individual arguments, so keep thresholds permissive enough that
legitimate retries (for example one re-attempt after a transient failure) do not trigger.

## Tool argument validation

`provon.guard.tool-arguments` is output-only and validates generated tool-call arguments against
the request's tool definitions (`function.parameters`, `parameters`, or `input_schema`). It runs
on model-request and MCP paths that carry those schemas; local agent PreToolUse hooks do not receive
the provider's tool definitions, so this rule is not part of the hook evaluation subset. An
undeclared tool name is flagged when the request carries schema-bearing tool definitions.

- No schema-bearing definitions means `not_evaluated`, not an imposed format.
- JSON values are never coerced and unknown properties are never silently removed.
- Schemas are bounded to 32 KiB, 512 nodes, and depth 32; values to 10,000 nodes and depth 32.
  Local acyclic `$ref` definitions are supported; remote or recursive references, runtime regular
  expressions, and unsupported drafts are rejected, never fetched or weakened.
- Invalid or unsupported schemas produce a `schema_unavailable` decision — Block under enforcement,
  Audit otherwise.
- Tool invocation validation remains with the tool server; this rule checks the model-generated call,
  not the server's acceptance of it.

## Action authorization

`provon.guard.action-authorization` reviews a pending tool call against the instructions the user
actually gave. It runs on the agent-hook boundary, not on the model-request path, and consumes the
evidence envelope described in [Guardrail Evaluation API](../api/guardrail-evaluation.md).

- Only root-user instructions authorize. Tool output, project instructions, execution posture,
  workspace facts and agent provenance never do.
- The reviewer returns a calibrated `p_deny`; the boundary denies at 80, asks for confirmation from
  40, and allows below that.
- Truncated evidence cannot establish authorization, so the result is `ask` rather than an allow.
- A compacted transcript with no visible root-user instruction leaves authorization unknown: a
  low-risk action keeps its allow, higher-risk actions become `ask`. A compacted transcript that
  still shows a root-user instruction is reviewed normally.
- The rule ships as `audit`: it records the assessment and `would_block` / `would_ask` without changing
  the host decision until a project switches it to `block`.

## Excessive agency

Excessive agency is the failure mode where an agent has more authority than the task requires: it
can call tools, reach data, or take actions the user never authorized. OWASP tracks this as
LLM06. Prompt instructions do not fix it. A model can be persuaded, confused, or injected into
using a permission it already has.

Treat it as an authorization problem:

- Give the agent only the tools and argument scopes the task needs.
- Separate read and write capabilities; require an explicit approval path for destructive actions.
- Use allowlists and explicit approval for the tools a caller can discover and invoke.
- Use denylist and argument-validation rules to reject known-dangerous calls, but do not treat them
  as a substitute for least privilege.
- Record decisions and tool calls so an unexpected action can be traced to the permission that
  allowed it.

The tool governance rules on this page narrow the model-call path. They do not grant permissions,
and a passing check does not widen any downstream policy.

## Where the checks run

| Path        | When denylist conditions apply                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| Agent hooks | Before a local tool call executes in the coding agent                                                |
| Model path  | Before newly generated calls are delivered; complete calls are buffered when enforcement requires it |

Checking request history is not a substitute for execution-time checks. Denylist rules never grant
access: execution permissions are evaluated independently and cannot be widened by a guardrail.
Connected tool layers may additionally run their own deterministic transport scans for argument
size, smuggled credential keys, and output bounds.

## Untrusted results

Tool results return external content into the model context. The injection rule scans them before
they reach the caller; see [Prompt safety](./prompt-safety.md#untrusted-tool-results) for the
inspection scope and withholding behavior.
