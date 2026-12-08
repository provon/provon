<p align="center">
  <img src="./assets/lockup.svg" width="420" alt="Provon — Agent Security Gateway"/>
</p>

<p align="center">
  <b>Agent Security Gateway</b><br/>
  <sub>Guard the agent. Diagnose the task.</sub>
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

**A successful call doesn't mean a safe agent.** An agent can follow injected instructions, expose customer data, or use credentials with more access than the task needs.

Provon protects model calls and MCP tool access in real time, then uses trace evidence to diagnose failures and guide repairs.

<p align="center">
  <img src="./assets/security-gateway.svg" width="920" alt="Provon guards model calls through the AI Gateway and tool access through the MCP Gateway, then reviews trace evidence to produce Findings and repair directions"/>
</p>

## What is an Agent Security Gateway?

An agent security gateway is the enforcement point between an agent and everything it can touch: model providers, MCP servers, APIs, and tools. It decides whether each action is allowed, holds upstream credentials, and records what was requested, decided, and executed.

Provon is the open-source implementation: one runtime for model and tool calls, with trace evidence linking each blocked action to a Finding and its repair. It is an enforcement point, not a policy authority — rules, categories, and term lists are yours to configure, with no shipped content stance or word list. Prompt firewalls read text. Provon governs actions.

- **Security engineers** get in-path guardrails, MCP principal policy, and audit evidence.
- **Platform teams** get one OpenAI-compatible endpoint, self-hosted or managed, with no vendor in the request path.
- **AI engineers** get causal traces and evidence-backed Findings instead of raw request logs.

## What Provon Does

- **[Guard model calls](./docs/guardrails/index.md).** The OpenAI-compatible AI Gateway protects sensitive data, detects injection, and enforces tool policies, output schemas, and token budgets across requests and streamed responses. Start in **Audit**, then **Enforce**.
- **[Govern tool access](./docs/mcp/index.md).** The MCP Gateway controls which tools each caller can discover and invoke with principal allow/deny policy, publish state, sealed upstream credentials, OpenAPI import, and bounded audit evidence. Federation tools are default-deny until published and explicitly allowed.
- **[Diagnose the whole run](./docs/findings/index.md).** Analyze the goal, tool activity, and final answer together. Group supported failures into **Findings** with trace evidence, cause assessments, and repair directions.
- **[Hand off the fix](./docs/findings/repair-handoff.md).** Send Findings to GitHub, GitLab, Linear, or Jira with evidence and verification context attached. Your team or coding agent implements the repair; new traces help verify it.

Capture traces through the Gateway, [OpenTelemetry](./docs/tracing/opentelemetry.md), [live agent hooks](./docs/cli/install-hooks.md), or [transcript sync](./docs/tracing/agent-transcripts.md). Add application spans to include tool execution and activity outside the Gateway.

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

### 2. Connect a model

Open the Workbench at `http://127.0.0.1:3000`, create a project, and copy its API key. Under **Providers**, add your provider key and set **Request traces** to **Everything**.

Point your OpenAI-compatible client at `http://127.0.0.1:3000/gateway/v1`, or send a test request:

```bash
export PROVON_API_KEY="your_project_api_key"

curl -i http://127.0.0.1:3000/gateway/v1/chat/completions \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -H "x-otel-gen-ai-conversation-id: quickstart-conversation-1" \
  -d '{
    "model": "your-configured-model",
    "messages": [{ "role": "user", "content": "What makes an agent safe?" }]
  }'
```

Replace `your-configured-model` with an enabled model. Confirm the response succeeds and the request appears in **Traces**.

### 3. Enable protection and diagnosis

- **Guardrails** — Review matches in **Audit**, then switch to **Enforce** for the policies you want to apply.
- **Findings** — Enable diagnostic **Rules** and run an agent task with a clear goal and tool activity. Review Findings and hand off repairs to your issue tracker.

Findings appear when recorded evidence supports a diagnosis; a healthy run may produce none.

[Full quickstart](./docs/get-started/quickstart.md) · [Gateway setup](./docs/ai-gateway/quickstart.md) · [MCP setup](./docs/mcp/quickstart.md)

## Self-hosting

Run Provon on **Node.js** or **Cloudflare** in your own infrastructure. Node starts as a single server with SQLite, DuckDB, and local blob storage. Configure your providers, trace capture, retention, and integrations.

[Self-hosting guide](./docs/self-hosting/index.md) · [Security and privacy](./docs/self-hosting/security.md) · [Trust page](https://provon.dev/trust)

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup and checks.

## License

[MIT](./LICENSE).
