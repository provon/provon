<p align="center">
  <img src="./assets/lockup.svg" width="420" alt="Provon — The decision layer for agents"/>
</p>

<p align="center">
  <b>The decision layer for agents</b><br/>
  <sub>Guard every model call and tool action with rules, decision models, or any LLM.</sub>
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

**A successful call doesn't mean a finished task.** An agent can loop on the same tool, overrun its token budget, send sensitive data to the model provider, or call a tool with more access than the task needs.

Provon guards every model call and tool action at the decision layer, applies your rules, decision models, and LLM checks to each, and turns the trace evidence into diagnosed Findings and tracked fixes.

<p align="center">
  <img src="./assets/security-gateway.svg" width="920" alt="Provon is the decision layer for agents: rules, decision models, and any LLM guard model calls and tool actions, then trace evidence produces Findings and repair directions"/>
</p>

## The decision layer for agents

Provon is the enforcement point between an agent and everything it can touch: model providers,
APIs, and local tools. It decides whether each action is allowed, denied, or needs
confirmation, holds upstream credentials, and records what was requested, decided, and executed.

Provon is the open-source implementation: one decision layer for model calls and tool actions, with
trace evidence linking each blocked action to a Finding and its repair. It is an enforcement point,
not a policy authority — rules, categories, and term lists are yours to configure, with no shipped
content stance or word list.

- **Security and platform teams** get in-path guardrails and audit evidence.
- **Platform teams** get a self-hosted or managed decision layer that holds provider
  credentials server-side and keeps guard decisions under their control.
- **AI engineers** get causal traces and evidence-backed Findings instead of raw request logs.

## What Provon Does

- **Guardrails — rules, decision models, or any LLM.** Evaluate every model call and tool action
  with deterministic rules, calibrated SystemOne-compatible decision models, or any LLM detector.
  Guardrails protect sensitive data, detect injection and
  content-policy violations, enforce tool arguments and output schemas, and cap token budgets across
  requests and streamed responses. Start in **Audit**, then **Enforce**.
- **Enforcement — hooks, API, SDKs, and the DSH plugin.** Block at the boundary through
  [Agent Hooks](./docs/connect/agent-hooks.md) (PreToolUse for Claude Code, Codex, Cursor,
  OpenCode, and Pi), the [HTTP API](./docs/connect/guard-api.md) and the
  [TypeScript](./docs/connect/typescript-sdk.md)/[Python](./docs/connect/python-sdk.md) SDKs
  (`POST /v1/guard`, project derived from the API key), or the
  [DeepSeek Harness plugin](./docs/connect/dsh.md).
- **Observability & findings.** Capture causal traces through
  [OpenTelemetry](./docs/tracing/opentelemetry.md) or the trace companion bundled with live
  guard hooks. Analyze the goal, tool activity, and final answer together; group supported failures into **[Findings](./docs/findings/index.md)** with trace
  evidence, cause assessments, and repair directions. Coding agents can investigate the same
  evidence through the published [`@provon/mcp-server`](./docs/connect/mcp-server.md).
- **Hand off the fix.** Send Findings to GitHub, GitLab, Linear, or Jira with evidence and
  verification context attached. Your team or coding agent implements the repair; new traces help
  verify it.

See [Choose an integration](./docs/connect/index.md) for the three entries and
their capabilities. Add application spans to include tool execution and activity outside the
request paths.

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

Follow the installer output to start the server. With the default macOS / Linux installation:

```bash
source ~/.provon/env
~/.provon/bin/provon-server
```

### 2. Connect one of three entries

Open the Workbench at `http://127.0.0.1:3000`, create a project, and copy its API key. Then pick the entry that matches your agent:

- **Agent Hook** — for Claude Code, Codex, Cursor, OpenCode, or Pi, authenticate and install one integrated hook (synchronous decisions plus session evidence):

  ```bash
  provon auth login
  provon hook install
  ```

- **API & SDK** — call the guard decision API from your runtime, or use the
  [TypeScript](./docs/connect/typescript-sdk.md) / [Python](./docs/connect/python-sdk.md) SDK (`npm i @provon/sdk`
  or `pip install provon`). The guard decision endpoint is `POST /v1/guard`; the project is derived
  from the API key, so no project id is sent. See the
  [Guard API guide](./docs/connect/guard-api.md) for a curl example. Model-backed checks and
  diagnosis run server-side — add a provider key and enable a model under
  **Workbench Settings → Models**; the deterministic rule in this quickstart needs none.

- **DeepSeek Harness plugin** — `provon plugin install dsh` installs `@provon/dsh` into a dsh profile for in-process guard decisions and complete turn traces; see the [DSH guide](./docs/connect/dsh.md).

See [Choose an integration](./docs/connect/index.md) for the full comparison.

### 3. Enable protection and diagnosis

- **Rules** — Configure both in-path **Enforcement** guardrails (review matches in **Audit**, then switch to **Enforce**; add a decision model or LLM detector alongside deterministic rules) and post-hoc **Diagnosis** families on the unified **Rules** page (`/rules`).
- **Findings** — Enable diagnostic **Rules** and run an agent task with a clear goal and tool activity. Review Findings and hand off repairs to your issue tracker.

Findings appear when recorded evidence supports a diagnosis; a healthy run may produce none.

[Full quickstart](./docs/get-started/quickstart.md) · [Choose an integration](./docs/connect/index.md) · [HTTP API](./docs/connect/guard-api.md)

## Self-hosting

Run Provon on **Node.js** or **Cloudflare** in your own infrastructure. Node starts as a single server with SQLite, DuckDB, and local blob storage. Configure your providers, trace capture, retention, and integrations.

The fastest self-hosted start is Docker Compose from a checkout (the image is also published to GHCR on each release):

```bash
docker compose up -d --build   # http://127.0.0.1:3000
```

[Self-hosting guide](./docs/self-hosting/index.md) · [Node + Docker Compose](./docs/self-hosting/node.md) · [Security and privacy](./docs/self-hosting/security.md) · [Trust page](https://provon.dev/trust)

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup and checks.

## License

[MIT](./LICENSE).
