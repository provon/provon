---
description: 'Connect an agent to Provon through Agent Hooks, the Guard API or SDKs, or the DeepSeek Harness plugin — all on the same guard decision contract.'
updated: 2026-12-12
---

# Connect your agent

Provon is the **decision layer for agents**. Pick one integration to start; every blocking path
evaluates the same project guardrails and returns an `allow`, `deny`, or `ask` decision. You can
add more surfaces later — they are not mutually exclusive.

| Path                 | Best for                                                                       | How a decision reaches the action                                                                 | Guide                                           |
| -------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **Agent Hooks**      | Coding agents that run tools locally: Claude Code, Codex, Cursor, OpenCode, Pi | A synchronous `PreToolUse` hook asks Provon before the tool runs; trace hooks capture the session | [Agent hooks](./agent-hooks.md)                 |
| **Guard API & SDK**  | Your own app or runtime; curl, TypeScript, Python, or Go                       | `POST /v1/eval` for one pending tool call (project from the API key)                              | [Guard API](./guard-api.md) · [SDKs](./sdks.md) |
| **DeepSeek Harness** | DeepSeek Harness (`dsh`) profiles                                              | The `@provon/dsh` bundle decides in-process and records each turn                                 | [DSH plugin](./dsh.md)                          |

All three need a project and a project API key with `evaluations:invoke` (the default project key
includes it). The built-in **Workbench onboarding** generates that key and walks through the same
choice — see [Workbench onboarding](../get-started/workbench-onboarding.md).

## Which path should I choose?

| Situation                                                                            | Start with                                                                                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| I use Claude Code, Codex, Cursor, OpenCode, or Pi and want blocks before tools run   | [Agent Hooks](./agent-hooks.md)                                                                                                 |
| I want to call guard decisions from my own code                                      | [TypeScript SDK](./typescript-sdk.md) · [Python SDK](./python-sdk.md) · [Go SDK](./go-sdk.md) · [Guard API](./guard-api.md)     |
| I run DeepSeek Harness                                                               | [DSH plugin](./dsh.md)                                                                                                          |
| I already have OTLP instrumentation or historical transcripts and only want evidence | [OpenTelemetry](../tracing/opentelemetry.md) · [Agent transcripts](../tracing/agent-transcripts.md) (observe only, no blocking) |

## The three blocking paths

### 1. Agent Hooks

`provon setup guard` installs a synchronous `PreToolUse` hook; `provon setup ingest` installs
asynchronous `PostToolUse`/`Stop` trace hooks. Run both for blocking plus trace evidence:

```bash
provon auth login
provon setup guard
provon setup ingest
```

A deny returns a reason to the agent and the tool never runs. In **Audit** mode the hook records the
would-be block and lets the call proceed. If the decision API is unreachable, the hook follows the
configured fail mode (`open` by default, `closed` on request). See
[Agent hooks](./agent-hooks.md) for supported tools, event mappings, and troubleshooting.

### 2. Guard API & SDK

Send the pending tool call as an evidence envelope to `POST /v1/eval` and enforce the returned
decision in your runtime. The project is derived from the API key, so no project id is required;
the nested `POST /v1/projects/<PROJECT_ID>/eval` route remains for Workbench sessions and explicit
project-scoped callers. The TypeScript, Python, and Go SDKs are typed clients over
the same endpoint. See the [Guard API](./guard-api.md) for a curl example,
[SDK overview](./sdks.md), and the full
[Guardrail Evaluation API](../api/guardrail-evaluation.md) contract.

### 3. DeepSeek Harness plugin

Install `@provon/dsh` into the dsh profile you run. The cordis bundle guards tool calls in-process
and records one trace per turn, with `observe`/`protect` modes. See the
[DSH plugin](./dsh.md) for install and configuration. Do not run it together with the generated dsh
hooks.

### 4. MCP server for investigation

The standalone [`@provon/mcp-server`](./mcp-server.md) exposes one project's traces,
conversations, and Findings as MCP tools for coding agents such as Claude Code, Codex, and Cursor.
It is a read-only API client by default (opt-in write tools) and is **not** an enforcement path:
use hooks or the Guard API/SDK to block calls.

## Model-backed checks run server-side

Model-backed guardrails (semantic policies, content review, and decision models) call the model
you configure in Workbench **Settings → Models** through Provon's server-side model invoker. They
run as part of a Guard API/SDK evaluation or a hook decision; they are not a separate client
endpoint and cannot see local tool execution that never enters the evaluation envelope. Pair hooks
or the Guard API with model-backed checks when agents run tools locally.

## After you connect

1. [Add your first rule](../get-started/quickstart.md) — one deterministic term block, no provider
   key needed.
2. Run one representative agent action.
3. Open [Traces](../tracing/index.md) to see the decision and [Findings](../findings/index.md) for
   clustered recurring issues.

## Troubleshooting

| Symptom                       | Likely cause                                                      | Fix                                                                        |
| ----------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Hook or SDK returns 403       | Key lacks `evaluations:invoke`, or the hook is not trusted        | Use a default-capability key; re-run `provon setup guard`; trust the hook  |
| Hook denies everything        | Broad rule with a Block action, or fail `closed` during an outage | Review the rule in **Rules → Guardrails**; set it to Log; check the origin |
| SDK timeouts                  | Unreachable `baseUrl` or a timeout below the review deadline      | Check origin/network; raise the timeout; set an explicit fail mode         |
| No trace after a run          | Ingest hook not installed or wrong project key                    | Run `provon setup ingest`; verify the key matches the project              |
| Transcript sync finds nothing | Unsupported format or empty directory                             | Preview with `--dry-run --print-sample`; see [Ingest sync](../cli/sync.md) |
