<p align="center">
  <img src="./assets/lockup.svg" width="420" alt="Provon — The decision layer for agents"/>
</p>

<p align="center">
  <b>The decision layer for agents</b><br/>
  <sub>Every agent action, decided by rules, decision models, or LLMs.</sub>
</p>

<p align="center">
  <a href="https://github.com/provon/provon/stargazers"><img src="https://img.shields.io/github/stars/provon/provon?style=flat-square&color=0F172A&label=star" alt="GitHub stars"/></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-047857?style=flat-square" alt="MIT license"/></a>
  <a href="https://discord.gg/provon"><img src="https://img.shields.io/badge/Discord-join-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Join Discord"/></a>
  <a href="https://github.com/provon/provon/discussions"><img src="https://img.shields.io/badge/discussions-GitHub-0F172A?style=flat-square&logo=github&logoColor=white" alt="GitHub Discussions"/></a>
  <a href="https://github.com/provon/provon/labels/good%20first%20issue"><img src="https://img.shields.io/github/issues/provon/provon/good%20first%20issue?style=flat-square&color=2563EB&label=good%20first%20issues" alt="Good-first issues"/></a>
</p>

<p align="center">
  <a href="#quickstart"><b>Quickstart</b></a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://demo.provon.dev">Demo</a> ·
  <a href="https://provon.dev">Website</a>
</p>

---

## Why Provon

Agents no longer just answer — they run commands, read your files, and call your APIs. A wrong
answer is annoying. A wrong action is an incident.

Without a decision point, every agent run is a leap of faith: loops burn the token budget,
secrets leave the machine, injected instructions steer the agent, and over-privileged tools do
damage before you ever see the trace.

Provon is the decision layer in front of every model call and tool action. Synchronous rules and
LLM checks stop bad actions before they run; every decision becomes evidence that clusters into
**Findings**, and settled sessions become **Memory**, so the next run is safer than the last.

<p align="center">
  <img src="./assets/decision-layer.svg" width="980" alt="Coding agent icons send traces through the Provon decision layer, which fans out in parallel to Guardrails, Findings, and Memory"/>
</p>

## What you get

- **Guardrails** — deterministic rules, calibrated decision models, or any LLM detector for prompt
  injection, sensitive data, tool governance, output contracts, and token budgets. Start in Audit,
  then Enforce.
- **Every boundary connected** — [Agent Hooks](./docs/connect/agent-hooks.md) for Claude Code,
  Codex, Cursor, OpenCode, and Pi; the official [TypeScript](./docs/connect/typescript-sdk.md) /
  [Python](./docs/connect/python-sdk.md) / [Go](./docs/connect/go-sdk.md) SDKs; and the
  [DeepSeek Harness plugin](./docs/connect/dsh.md).
- **Traces & Findings** — causal [OpenTelemetry](./docs/tracing/opentelemetry.md) evidence clusters
  recurring failures into reviewable [Findings](./docs/findings/index.md) with citations and repair
  handoff to GitHub, GitLab, Linear, or Jira.
- **Memory** — settled conversations yield cited [durable memories](./docs/memory/index.md)
  (conventions, decisions, preferences) that sync with the workspace `MEMORY.md` and reach the next
  session via [hooks/DSH](./docs/memory/injection.md).
- **Investigation MCP** — [`@provon/mcp-server`](./docs/connect/mcp-server.md) lets any MCP client
  query one project's traces, Findings, and rules (read-only by default).
- **Desktop app** — the official macOS client ([desktop](./desktop/README.md)) opens a Provon
  Workbench in a native window, bundles the CLI, and connects local coding agents to a project. It
  defaults to Provon Cloud and accepts a custom server URL.
- **Self-host anywhere** — [Node.js](./docs/self-hosting/node.md) (SQLite/libSQL + DuckDB) or
  [Cloudflare](./docs/self-hosting/cloudflare.md) (Workers + D1 + Queues).

Provon is the open-source implementation: an enforcement point, not a policy authority. Rules,
categories, and term lists are yours to configure — there is no shipped content stance or word
list. It does not edit your repository or apply patches; your team owns the fix.

## Quickstart

### 1. Install

**macOS / Linux:**

```bash
curl -fsSL https://provon.dev/install.sh | sh
```

**Windows:**

```powershell
irm https://provon.dev/install.ps1 | iex
```

With the default install, start the server and open the Workbench:

```bash
source ~/.provon/env
~/.provon/bin/provon-server   # http://127.0.0.1:3000
```

Prefer containers? `docker compose up -d --build`. See the [install guide](./docs/get-started/install.md).

### 2. Connect one path

Create a project in the Workbench and copy its API key, then choose how your agent connects:

- **Coding agent hooks** — synchronous decisions plus session capture:

  ```bash
  provon auth token set --api-key <PROVON_API_KEY> --project <PROJECT_ID>
  provon hook install                 # or --agent claude-code / cursor / codex / opencode / pi / qwen / droid / copilot / hermes / kimi / zcode / minimax / trae / workbuddy / …
  ```

- **Your own runtime** — use the official [TypeScript](./docs/connect/typescript-sdk.md),
  [Python](./docs/connect/python-sdk.md), or [Go](./docs/connect/go-sdk.md) SDK (the project is
  derived from the key); see [SDKs](./docs/connect/sdks.md).
- **DeepSeek Harness** — `provon plugin install dsh`.

See [Connect your agent](./docs/connect/index.md) for the full comparison.

### 3. Add one rule and verify

Enable **Rules → Guardrails → Custom policy terms** with a term such as `confidential` and action
**Block**, then use **Test a call**. A matching tool call is denied and appears in **Sessions**.
Enable a diagnostic or memory rule to turn settled sessions into Findings and memories.

The complete walkthrough is the [Quickstart](./docs/get-started/quickstart.md).

## Documentation map

| Goal                 | Start here                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Understand the model | [What Provon does](./docs/get-started/index.md) · [Core concepts](./docs/get-started/core-concepts.md)                                                        |
| Connect an agent     | [Connect overview](./docs/connect/index.md) · [Agent hooks](./docs/connect/agent-hooks.md)                                                                    |
| Configure rules      | [Guardrails](./docs/guardrails/index.md) · [Diagnostic rules](./docs/findings/rules.md) · [Memory rules](./docs/memory/rules.md)                              |
| Operate traces       | [Trace model](./docs/tracing/trace-model.md) · [Explore](./docs/tracing/explore.md) · [OpenTelemetry](./docs/tracing/opentelemetry.md)                        |
| API reference        | [API overview](./docs/api/index.md) · [Memory API](./docs/api/memories.md)                                                                                    |
| Self-host            | [Architecture](./docs/self-hosting/architecture.md) · [Configuration](./docs/self-hosting/configuration.md) · [Operations](./docs/self-hosting/operations.md) |

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup and checks.

## License

[MIT](./LICENSE).
