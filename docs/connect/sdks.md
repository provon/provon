---
description: 'Official Provon SDKs — TypeScript (@provon/sdk), Python (provon), and Go (github.com/provon/provon/sdk/go) clients for the public HTTP API grouped by route family: guard, memories, and traces.'
updated: 2026-12-24
---

# SDKs

The official SDKs are the supported programmatic way to connect your own runtime to Provon.
Construct one with an API key (and optional base URL). A project-scoped key derives its project;
an organization API key reaches every project in its organization — pass a project id per call for
project-attributed routes, or call guard without one to evaluate organization rules only.
All three are clients for the Provon public HTTP API organized by HTTP route family: `guard`,
`memories`, and `traces`. Use `guard.decide(...)` before a tool runs — it validates the request,
verifies the returned action hash, and applies your host policy (`onFailure`, `onAsk`) to return a
`GuardVerdict`; `guard.session(...)` adds conversation state. Pass a project id per call to target
the `/v1/projects/:projectId/...` twin where the API provides one.

```mermaid
flowchart LR
  A["Your app"] --> B["TypeScript · Python · Go"]
  B --> G["guard · memories · traces"]
  G --> E["Provon HTTP API"]
  E --> D{"allow / deny / ask"}
```

## Pick your language

<CardGrid columns="3">
  <Card title="TypeScript" icon="plug" href="./typescript-sdk.md" desc="@provon/sdk · Node 22+ · npm install @provon/sdk"/>
  <Card title="Python" icon="terminal" href="./python-sdk.md" desc="provon · Python 3.9+, sync + async httpx · pip install provon"/>
  <Card title="Go" icon="cpu" href="./go-sdk.md" desc="github.com/provon/provon/sdk/go · Go 1.22+, standard library only"/>
</CardGrid>

| SDK               | Package                           | Install                                         | Runtime                    |
| ----------------- | --------------------------------- | ----------------------------------------------- | -------------------------- |
| TypeScript / Node | `@provon/sdk`                     | `npm install @provon/sdk`                       | Node 22+                   |
| Python            | `provon`                          | `pip install provon`                            | Python 3.9+ (sync + async) |
| Go                | `github.com/provon/provon/sdk/go` | `go get github.com/provon/provon/sdk/go@latest` | Go 1.22+                   |

## What the SDKs provide

| Capability          | TypeScript (`@provon/sdk`)                                                   | Python (`provon`)                                                            | Go module                                                                            |
| ------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Guard decision      | `guard.decide(request, options?)` returns a `GuardVerdict`                   | `client.guard.decide(request, ...)` returns a `GuardVerdict`                 | `client.Guard.Decide(ctx, request, options...)`                                      |
| Host failure policy | `failureHandling` / `onFailure`: `'throw'` (default), `'open'`, `'closed'`   | `failure_handling` / `on_failure`: `"throw"` (default), `"open"`, `"closed"` | `WithFailureHandling` / `OnFailure` (`FailureThrow`, `FailureOpen`, `FailureClosed`) |
| Ask policy          | `onAsk`: `'deny'` (default), `'return'`                                      | `on_ask`: `"deny"` (default), `"return"`                                     | `OnAsk`: `AskPolicyDeny` (default), `AskPolicyReturn`                                |
| Conversation state  | `guard.session({ conversationId })` with compare-and-set `GuardSessionStore` | `client.guard.session(conversation_id=...)` with CAS store                   | `client.Guard.Session(...)` with CAS store                                           |
| Raw envelope        | `guard.decideEnvelope(envelope, options?)`                                   | `client.guard.decide_envelope(envelope, ...)`                                | `client.Guard.DecideEnvelope(ctx, envelope, ...)`                                    |
| Memories            | `memories.context/list/create/get/update/delete`                             | `client.memories.context/list/create/get/update/delete`                      | `client.Memories.Context/List/Create/Get/Update/Delete`                              |
| Traces              | `traces.ingest/ingestBytes/list/get/spans`                                   | `client.traces.ingest/ingest_bytes/list/get/spans`                           | `client.Traces.Ingest/IngestBytes/List/Get/Spans`                                    |
| Decision evidence   | `recordDecision` (default on) plus `traceId` / `parentSpanId`                | `record_decision` plus `trace_id` / `parent_span_id`                         | `WithRecordDecision` plus `TraceID` / `ParentSpanID`                                 |
| Per-call transport  | `signal`, `timeoutMs`, `headers`, `projectId`                                | `timeout`, `headers`, `project_id`                                           | `context.Context`, `Headers`, `ProjectID`                                            |

`guard.decide` accepts the full pending tool-call contract, including `mcp`, `network`,
`file_write`, `files` and `argumentsTruncated`, and applies the same safety semantics as installed
agent hooks: action-hash verification, always deny on `401`/`403`/`413`, `not_evaluated`/failed
review handling, cursor-rejection recovery and an ask policy. Failure handling defaults to `throw`;
use `closed` when unguarded execution during an outage is unacceptable.

All three SDKs authenticate with `Authorization: Bearer <api_key>` and default the base URL to `https://api.provon.dev`; point it at a self-hosted origin otherwise. They cover the **tool-execution boundary** and do not proxy model traffic.

> [!NOTE]
> All three SDKs cover the memory management routes and the trace ingest/read routes directly, and
> validate responses strictly before returning typed objects. For session-start memory context, see
> [Memory injection](../memory/injection.md).

## Not writing code?

- Installed coding agents call the same decision contract automatically: [Agent Hooks](./agent-hooks.md).
- Choosing an integration: [Connect your agent](./index.md).
