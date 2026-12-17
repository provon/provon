# Core Concepts

Provon turns evidence from real agent runs into reviewable artifacts that support
repair and evaluation.

## The Improvement Loop

```mermaid
flowchart LR
  agent["Agent"] --> capture["HTTP API, SDK, or agent hooks"]
  capture --> traces["Trace evidence"]
  traces --> findings["Findings"]
  findings --> repair["Repair workflow"]
  repair --> agent
```

The repair workflow is the core loop: evidence → Findings → repair handoff → verification against
the next traces.

Every derived artifact keeps a path back to the evidence that motivated it. This makes improvements
reviewable instead of treating model output or automated diagnosis as unquestioned truth.

## Traces

A Trace records one causally connected execution. For an agent, that can include model calls, tool
calls, retrieval, handoffs, latency, token usage, cost, errors, and the final response.

Multiple traces can belong to one conversation. Stable conversation identity lets Provon evaluate a
multi-turn outcome instead of judging isolated requests.

See [Tracing](../tracing/index.md) and the [Trace model](../tracing/trace-model.md).

## Findings

A Finding is a supported, actionable problem distilled from one or more conversation occurrences.
It combines a cause assessment, severity, confidence, remediation direction, and evidence
references.

Findings are intended for review and repair. They can be confirmed, dismissed, resolved, or handed
off to an issue tracker.

See [Findings](../findings/index.md).

## HTTP API and guard decisions

Provon's HTTP API is the API & SDK integration entry. Its guard decision endpoint
`POST /v1/guardrails/evaluate` returns synchronous `allow`, `deny`, or `ask` decisions for a
pending tool call and the surrounding evidence. Model-backed checks (semantic policies, content
review, and diagnosis) run server-side through the same model configuration in Workbench
**Settings → Models**; they resolve the configured model, apply the project's guardrail policy,
and emit trace evidence.

Guardrails protect the model-call and tool-execution boundaries you connect; passing a guardrail
is not proof that the agent completed the user's goal, and application authorization and tool
execution remain your responsibility.

Applications can call providers directly and export OpenTelemetry for passive evidence, but that
path cannot block a call. For tool-call decisions from your own runtime, use the guard API or the
[TypeScript](../connect/typescript-sdk.md)/[Python](../connect/python-sdk.md)/[Go](../connect/go-sdk.md) SDKs.

See the [HTTP API overview](../connect/guard-api.md).

## Agent hooks

Agent hooks are the tool-execution boundary for local coding agents. A synchronous `PreToolUse` hook
asks Provon for an allow/deny decision before a tool runs; asynchronous trace hooks upload the
session. A rule with the **Log** action records a would-be block; a rule with the **Block** action
denies the tool call.

See [Agent hooks](../connect/agent-hooks.md).

## Success Check

After your first setup, confirm that:

- **Traces** shows a causally ordered execution for one agent run;
- one conversation groups related multi-turn traces;
- **Findings** review states and evidence links resolve back to the originating traces;
- model-backed checks, when configured, record their model attempts alongside the spans.

## Troubleshooting

Conceptual mismatches usually map to one of the concrete failure stages below:

- No trace reaches the project: [integration guidance](../connect/index.md) and
  [Troubleshooting](./troubleshooting.md).
- Traces exist but produce no Findings: [repair loop](../findings/repair-handoff.md) and
  [Troubleshooting](./troubleshooting.md#no-findings-appear-from-automatic-diagnosis).
- Guardrail action confusion: each enforcement rule is Off, Log, Block, or Redact/Limit.

## Next Steps

- Capture evidence: [Choose an integration](../connect/index.md).
- Walk the end-to-end flow: [Quickstart](./quickstart.md).
- Turn Findings into repairs: [Repair loop](../findings/repair-handoff.md).
