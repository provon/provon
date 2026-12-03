# Get started with Provon

Connect your agent, inspect what it did, and review supported failures with the evidence attached.
Use the AI Gateway when you also want routing and guardrails on model calls.

<CardGrid columns="2">
  <Card title="Send your first request" icon="rocket" href="./quickstart.md">
    Connect a provider, call the Gateway, and find the matching trace.
  </Card>
  <Card title="Install or access Provon" icon="key" href="./install.md">
    Choose an existing instance or deploy your own.
  </Card>
</CardGrid>

## Choose an integration

| Your boundary                                             | Use                                                       | What changes                                                        |
| --------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| Model calls from any app                                  | [AI Gateway](../ai-gateway/quickstart.md)                 | Point a supported client at Provon; guardrails can block or redact. |
| Tool calls in Claude Code, Codex, Cursor, OpenCode, or Pi | [Agent hooks](../tracing/agent-hooks.md)                  | Install PreToolUse guard hooks plus trace hooks.                    |
| Tool calls and turns in DeepSeek Harness                  | [DeepSeek Harness plugin](../tracing/deepseek-harness.md) | Install the native bundle; guard and trace run in-process.          |

Both paths can block in real time. Application instrumentation and historical transcript backfill
remain available as [advanced ingest](../tracing/opentelemetry.md); they observe but cannot block.

[Choose an integration](./choose-integration.md) before changing an existing setup.

## How the workflow fits together

```mermaid
flowchart LR
  agent["Your agent"] --> capture["Capture traces"]
  capture --> inspect["Inspect behavior"]
  inspect --> finding["Review a Finding"]
  finding --> repair["Repair in your workflow"]
  repair --> verify["Check new evidence"]
  verify --> inspect
```

| Step     | What you do                                               | Check before continuing                                              |
| -------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| Connect  | Select a project and choose the Gateway or hooks.         | The request or uploaded evidence appears in **Traces**.              |
| Inspect  | Review messages, spans, usage, and errors.                | The trace includes the goal and activity relevant to your question.  |
| Diagnose | Enable diagnostic **Rules** or analyze existing evidence. | Review any Finding against its cited evidence; none may be needed.   |
| Repair   | Hand a supported Finding to your issue tracker.           | The owner has a scoped problem and verification context.             |
| Verify   | Run the agent again after the change.                     | New traces show whether the original behavior improved or regressed. |

## What Provon controls

| Capability  | Scope                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| AI Gateway  | Routes model calls, applies configured limits and guardrails, and records requests when tracing is enabled.         |
| Agent hooks | Guards local tool calls before execution and uploads the surrounding session as trace evidence.                     |
| Tracing     | Collects and displays evidence from Gateway and hook capture; advanced OTLP and transcript ingest remain available. |
| Findings    | Presents supported diagnostic problems for review, confirmation, dismissal, and repair handoff.                     |
| Playground  | Compares model selections, prompts, messages, and generation parameters through the **AI Gateway**.                 |
| MCP Gateway | Governs calls to tools published through its endpoint; it does not control unrelated tool execution.                |

> Guardrails only apply at the boundary you connect. The Gateway controls model calls; hooks control
> local tool execution. OTLP and transcript uploads do not intercept either boundary. Gateway traces
> alone may not include tool execution outside the model-call path; add hooks or application
> instrumentation when that evidence matters.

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
  <Card title="Repair workflow" icon="stethoscope" href="./repair-loop.md">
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
