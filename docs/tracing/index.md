---
description: 'Agent tracing preserves the causal evidence of a run: goal, model calls, tool spans, retries, errors, and the terminal answer, so failures can be diagnosed.'
updated: 2026-12-03
---

# Agent Tracing

Provon tracing preserves the execution evidence needed to understand an agent run, diagnose repeatable
problems, and hand repair-ready context to coding agents. A useful trace connects the user goal, model calls,
tool execution, retries, errors, participants, and the terminal answer in causal order.

```text
agent activity -> traces -> conversations -> diagnosis -> Findings
```

A trace records what happened. A [Finding](../findings/index.md) is a supported conclusion produced from one
or more traces. Healthy conversations with weak or missing evidence should not produce Findings. Capture,
investigation, diagnosis, and repair are separate stages: a recorded trace does not by itself prove an issue,
and a closed repair item does not by itself prove the issue is gone.

## What is an agent trace?

An agent trace is the causal record of one run: the user goal, the model calls and tool spans in
order, retries and errors, the participants involved, and the terminal answer. Causal order
matters; a flat list of spans can show activity but cannot explain why an action happened.

Provon groups related requests into a conversation when caller context supplies a conversation id.
The trace remains the unit that records a specific execution.

## Evidence prerequisites

A trace view or a Finding only has meaning after the prerequisites below are met. A missing prerequisite shows
up as an empty or ungrouped view — not as evidence that the system is healthy.

| Prerequisite                             | What it enables                                                                                                                                       | Where to check                                                                     |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Project API key with `telemetry:ingest`  | OTLP and CLI uploads authenticate; without it intake returns `401`/`403`                                                                              | **API keys** in the Workbench; [`provon auth token set`](../cli/authentication.md) |
| `guardrails:evaluate` for hook decisions | The PreToolUse endpoint returns `403` without it                                                                                                      | **API keys** in the Workbench; [Agent hooks](../connect/agent-hooks.md)            |
| Reachable intake target                  | Exporter must point at the Provon OTLP endpoint, not a local debugger or a third-party collector                                                      | [OpenTelemetry](./opentelemetry.md); [Quickstart](../get-started/quickstart.md)    |
| Real boundary for guardrail facts        | Model-endpoint guardrail facts need proxied requests; guard API/SDK and hook facts need a decision call or installed trusted PreToolUse hook          | [HTTP API](../connect/guard-api.md); [Agent hooks](../connect/agent-hooks.md)      |
| Conversation identity                    | Requests share one Conversation when they carry `x-otel-gen-ai-conversation-id` (or an alias); CLI transcripts derive the group from their session id | [Trace model](./trace-model.md)                                                    |
| Rules enabled and a settled conversation | Automatic Findings need at least one enabled Rule and a conversation idle long enough to be diagnosed                                                 | [Diagnostic rules](../findings/rules.md)                                           |

> Guardrail facts come from model-endpoint decisions on real upstream calls, or from guard API/SDK
> and hook-side PreToolUse decisions on real tool calls. A locally generated transcript, a
> successful mock response, or a closed issue does not prove a guardrail fired, a fix works, or that
> a regression has been repaired.

## Integration paths

Three user-facing entries put evidence into Provon. All can block at their boundary; each
incoming record keeps its own trace identity and never rewrites another source's id.

```mermaid
flowchart LR
  API[HTTP API and SDKs] -->|proxied model calls + guard decisions| In[Provon intake]
  Hook[Agent hooks] -->|PreToolUse decisions + session events| In
  In --> View[Traces, Sessions, Findings]
```

| Entry point             | Typical user                                                                   | Prerequisites                                                                                          | Docs                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Guard API & SDK         | Any app or runtime calling the guard API/SDK or models through `/gateway/v1/*` | Project key with `guardrails:evaluate` and/or `gateway:invoke`; capture mode enabled for model traffic | [Guard API](../connect/guard-api.md) · [SDKs](../connect/sdks.md) · [Model endpoint](../connect/model-endpoint.md) |
| Agent hooks             | Claude Code, Codex, Cursor, OpenCode, or Pi during a session                   | `provon setup guard` + `provon setup ingest`; a key with `guardrails:evaluate` and `telemetry:ingest`  | [Agent hooks](../connect/agent-hooks.md)                                                                           |
| DeepSeek Harness plugin | dsh sessions that need guard decisions and complete turns                      | `@provon/dsh` installed in the dsh profile; a key with `guardrails:evaluate` and `telemetry:ingest`    | [DeepSeek Harness plugin](../connect/dsh.md)                                                                       |

For the step-by-step first run, follow the [Quickstart](../get-started/quickstart.md).

Application OTLP/HTTP and transcript backfill remain available as [advanced ingest](./opentelemetry.md).
They add evidence but do not intercept model calls or tool execution.

## Hierarchy

```mermaid
flowchart TD
  U[User] --> C[Conversation]
  C --> T1[Trace A]
  C --> T2[Trace B]
  T1 --> R[Root span]
  T1 --> S[Tool span]
  R --> E[Events and attributes]
```

| Unit              | Built from                                                                              | Purpose                                                       |
| ----------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Conversation      | `x-otel-gen-ai-conversation-id` on Gateway requests; transcript session id on CLI paths | One working session or agent thread; groups traces for review |
| Trace             | One incoming request batch (Gateway) or one session file/run (CLI)                      | Ordered work unit: root span plus child spans                 |
| Span              | A request, session root, tool call, or step                                             | Timing, model, tool name, usage, errors                       |
| Event / attribute | Messages, tool results, token usage, status codes                                       | Evidence payload attached to a span                           |

The Workbench presents this hierarchy under the **Traces** navigation section: the **Traces** list, the
**Sessions** (conversation) console, and the **Users** list, with Tree and Trajectory views on a detail page.
See [Explore traces](./explore.md).

## Capture semantics at a glance

| Question                        | Answer                                                                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What does `200` on intake mean? | Payload decoded, authorized, and accepted into processing. It is not proof the trace is rendered yet; read after processing, not immediately after the POST    |
| Which signals are accepted?     | Traces (and logs where the runtime enables them); unsupported signals receive `501`; code and retry behavior are listed in [OpenTelemetry](./opentelemetry.md) |
| Payload size                    | Default decoded OTLP request limit is 10 MiB; a single sync upload batch defaults to 8 MiB; oversized payloads receive `413`                                   |
| Duplicate uploads               | Stable transcript-derived ids and per-file content-hash state keep sync idempotent; retries do not duplicate traces                                            |
| Secrets on transcript sync      | The CLI redacts sensitive key names and known secret patterns before upload; see [Agent transcripts](./agent-transcripts.md)                                   |
| What stays local                | Transcript files themselves; sync state (content hashes, upload timestamps) in the CLI state directory                                                         |

## Diagnosis and repair checks

1. **Evidence exists** — at least one trace appears under Traces, and under Sessions when conversation grouping matters.
2. **Context is sufficient** — model, tool calls, timings, and grouping are visible. Thin traces (metadata only,
   no message or tool payloads) rarely satisfy a Rule's evidence floor.
3. **Rules are enabled** — the Findings page opens the **Diagnostic rules** popover; disabled Rules produce no Findings.
4. **Idle window passed** — automatic diagnosis runs after the inactivity delay (default 10 minutes);
   `provon traces summarize` summarizes but does not diagnose.
5. **Review is a decision, not proof** — model review proposes a queue item; a confirmed Finding remains a human or
   tool judgment, and a healthy conversation can legitimately yield no Finding.
6. **Repair closes only when evidence agrees** — see [repair semantics](../findings/repair-handoff.md). Closing an
   issue without verification leaves the Finding in `awaiting_verification`; a fresh recurrence flips it back to `regressed`.

## Documentation path

| User task                                                   | Start here                                          |
| ----------------------------------------------------------- | --------------------------------------------------- |
| Send the first trace and inspect it                         | [Tracing quickstart](../get-started/quickstart.md)  |
| Guard and trace Claude Code, Codex, Cursor, OpenCode, or Pi | [Agent hooks](../connect/agent-hooks.md)            |
| Guard and trace DeepSeek Harness sessions                   | [DeepSeek Harness plugin](../connect/dsh.md)        |
| Configure an SDK, Collector, or exporter                    | [OpenTelemetry](./opentelemetry.md)                 |
| Use native Claude Code telemetry                            | [Claude Code](./claude-code.md)                     |
| Use native Codex telemetry                                  | [Codex](./codex.md)                                 |
| Correlate multiple agents in one conversation               | [Multi-agent tracing](./multi-agent.md)             |
| Backfill transcript files                                   | [Agent transcripts](./agent-transcripts.md)         |
| Read traces in the Workbench and CLI                        | [Explore traces](./explore.md)                      |
| Understand spans, ids, and causality                        | [Trace model](./trace-model.md)                     |
| Keep evidence diagnosis-ready                               | [Diagnosis-ready tracing](./best-practices.md)      |
| Run intake safely under real traffic                        | [Production tracing](./production.md)               |
| Understand ingestion boundaries and acceptance rules        | [Ingestion boundaries](./telemetry-architecture.md) |
| Go from signals to published Findings                       | [Findings overview](../findings/index.md)           |
