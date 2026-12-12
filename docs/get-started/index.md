# What Provon does

Provon is the **decision layer for agents**. Connect an agent through Agent Hooks, the Guard API &
SDKs, or the DeepSeek Harness plugin, configure a rule, and every tool call or model request gets an
`allow`, `deny`, or `ask` decision. Blocks are recorded as traces by default; diagnosis clusters
recurring, same-kind issues into reviewable Findings your team can hand off and verify.

<CardGrid columns="2">
  <Card title="Run the Quickstart" icon="rocket" href="./quickstart.md">
    Connect one path, add one rule, block a call, and follow it into Traces and Findings.
  </Card>
  <Card title="Install or access Provon" icon="key" href="./install.md">
    Choose an existing instance or deploy your own.
  </Card>
</CardGrid>

## Choose an integration

| Your boundary                                             | Use                                                        | What changes                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Tool calls in Claude Code, Codex, Cursor, OpenCode, or Pi | [Agent hooks](../connect/agent-hooks.md)                   | Install PreToolUse guard hooks plus trace hooks.                             |
| Guard decisions from your own app or runtime              | [Guard API & SDK](../connect/guard-api.md)                 | Call the guard API directly or use the TypeScript/Python/Go SDKs.            |
| Model calls from any app                                  | [OpenAI-compatible endpoint](../connect/model-endpoint.md) | Point an OpenAI-compatible client at Provon; guardrails can block or redact. |
| Tool calls and turns in DeepSeek Harness                  | [DeepSeek Harness plugin](../connect/dsh.md)               | Install the native bundle; guard and trace run in-process.                   |

These entries can block in real time. Application instrumentation and historical transcript
backfill remain available as [advanced ingest](../tracing/opentelemetry.md); they observe but cannot
block.

[Connect your agent](../connect/index.md) compares the paths before changing an existing setup.

## How the guard loop fits together

```mermaid
flowchart LR
  agent["Your agent"] --> rule["Rule / decision model"]
  rule -->|allow / deny / ask| action["Tool or model action"]
  action --> capture["Trace evidence"]
  capture --> finding["Finding cluster"]
  finding --> repair["Repair in your workflow"]
  repair --> verify["Verify with new traces"]
  verify --> rule
```

| Step     | What you do                                                             | Check before continuing                                            |
| -------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Connect  | Pick hooks, Guard API/SDK, or the DSH plugin and a project key.         | A test decision returns `allow`/`deny`.                            |
| Guard    | Add a deterministic rule or model-backed check in **Guardrails**.       | The inline test blocks the sample.                                 |
| Observe  | Run the agent; hooks/DSH record the decision and session in **Traces**. | The trace includes the goal and the guard decision.                |
| Diagnose | Enable diagnostic **Rules** or analyze existing evidence.               | Review any Finding against its cited evidence; none may be needed. |
| Repair   | Hand a supported Finding to your issue tracker.                         | The owner has a scoped problem and verification context.           |
| Verify   | Run the agent again after the change.                                   | New traces show whether the behavior improved or regressed.        |

## What Provon controls

| Capability          | Scope                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP model endpoint | The OpenAI-compatible `/gateway/v1/*` surface routes model calls, applies configured limits and guardrails, and records requests when tracing is enabled. |
| Guard API and SDKs  | `POST /v1/guardrails/evaluate` and the TypeScript/Python/Go SDKs return synchronous allow/deny/ask decisions for tool calls.                              |
| Agent hooks         | Guards local tool calls before execution and uploads the surrounding session as trace evidence.                                                           |
| Tracing             | Collects and displays evidence from endpoint, SDK, and hook capture; advanced OTLP and transcript ingest remain available.                                |
| Findings            | Presents supported diagnostic problems for review, confirmation, dismissal, and repair handoff.                                                           |
| Playground          | Compares model selections, prompts, messages, and generation parameters through the HTTP model endpoint.                                                  |

> Guardrails only apply at the boundary you connect. The model endpoint controls model calls; the
> guard API/SDK and hooks control tool execution. OTLP and transcript uploads do not intercept
> either boundary. Model-endpoint traces alone may not include tool execution outside the model-call
> path; add hooks, the SDK, or application instrumentation when that evidence matters.

Provon does not edit your repository, apply repairs, or treat a generated diagnosis as proof.
Your team reviews Findings and owns changes in its existing development workflow.

## Continue

<CardGrid columns="3">
  <Card title="Workbench onboarding" icon="square-terminal" href="./workbench-onboarding.md">
    Follow the built-in setup flow.
  </Card>
  <Card title="Core concepts" icon="book-open" href="./core-concepts.md">
    Understand projects, traces, Rules, and Findings.
  </Card>
  <Card title="Repair workflow" icon="stethoscope" href="../findings/repair-handoff.md">
    Hand off a problem and verify the change.
  </Card>
  <Card title="Self-hosting" icon="server" href="../self-hosting/index.md">
    Deploy and operate your own instance.
  </Card>
  <Card title="CLI" icon="terminal" href="../cli/index.md">
    Capture and inspect evidence from the terminal.
  </Card>
  <Card title="API reference" icon="book-marked" href="../api/index.md">
    Automate supported workflows.
  </Card>
</CardGrid>
