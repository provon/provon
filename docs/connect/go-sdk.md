---
description: Install and use the Go SDK — guard decisions, project memories, and trace ingest/reads, with GuardSession, host failure/ask policies, and strict response validation.
updated: 2026-12-24
---

# Go SDK

`github.com/provon/provon/sdk/go` is the official dependency-free Go client
(Go 1.22+, standard library only) for the Provon public HTTP API. Methods are
grouped by HTTP route family on the client: `client.Guard`, `client.Memories`,
and `client.Traces`; pass `ProjectID` in per-call options to target the
`/v1/projects/:projectId/...` twin where the API provides one.

```mermaid
flowchart LR
  A["Tool call + transcript"] --> G["client.Guard.Decide / GuardSession"]
  G --> E["POST /v1/guard"]
  E --> V["GuardVerdict"]
  V --> D{"allow / deny / ask"}
  M["client.Memories.*"] --> MC["/v1/memories/*"]
  T["client.Traces.*"] --> TC["/v1/traces/*"]
```

## Install and initialize

```bash
go get github.com/provon/provon/sdk/go@latest
```

```go
import provon "github.com/provon/provon/sdk/go"

client, err := provon.NewClient(
	os.Getenv("PROVON_API_KEY"),
	// provon.WithBaseURL("https://api.provon.dev"), // default; self-hosted origin otherwise
	// provon.WithTimeout(8*time.Second),            // default
	// provon.WithFailureHandling(provon.FailureThrow), // default | FailureOpen | FailureClosed
	// provon.WithRecordDecision(true),              // default: record Trace decision span
)
if err != nil {
	log.Fatal(err)
}
```

The key needs the capabilities for the routes you call: `guard:invoke` for
decisions, `memory:read` / `memory:write` for memories, and `telemetry:ingest`
/ `telemetry:read` for traces; the project is derived from the key. A `Client`
is safe for concurrent use and should be reused.

## Guard decisions

`client.Guard.Decide(ctx, request, options...)` is the single guard entry point.
It validates and normalizes the request once, calls `POST /v1/guard`, verifies
the echoed action hash, applies host policy, and returns a `GuardVerdict`.

```go
verdict, err := client.Guard.Decide(ctx, provon.GuardRequest{
	ConversationID: "session_123",
	ToolCall: provon.ToolCall{
		Kind:          provon.KindShell,
		Name:          "Bash",
		Arguments:     map[string]any{"command": "rm -rf build"},
		CallID:        "call_2",
		CWD:           "/repo",
		Justification: "The user asked to clean the build directory.",
	},
	Delta: []provon.TranscriptEntry{
		provon.UserMessage("Clean up the build directory.", provon.WithEntryID("msg_1")),
		provon.AssistantMessage("I will confirm the contents first.", provon.WithEntryID("msg_2")),
	},
})
if err != nil {
	return err
}
if !verdict.Allowed {
	return fmt.Errorf("blocked by Provon: %s", verdict.Reason)
}
```

`GuardVerdict` always carries `Decision`, `Allowed`, `Failed`, `Reason`,
`Evaluation` and `Error`. `Evaluation` is `nil` on a handled request failure or
an action-hash mismatch.

All pending tool-call kinds and conditional fields are typed:

| Kind                                                                     | Required target fields                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `KindShell` / `KindTerminalInput` / `KindPermissions` / `KindNativeTool` | —                                                                                     |
| `KindMCP`                                                                | `MCP: &provon.McpTarget{Server: "github", Tool: "search", Connector: "github"}`       |
| `KindNetwork`                                                            | `Network: &provon.NetworkTarget{Host: "example.com", Protocol: "https", Port: &port}` |
| `KindFileWrite`                                                          | optional `Files: []string{...}`                                                       |

Set `ArgumentsTruncated: true` when you truncated arguments before sending.
`Runtime`, `Agent`, `Workspace`, and `ProjectInstructions` use the wire's
camelCase names through typed structs (`RuntimeInfo`, `AgentInfo`,
`WorkspaceInfo`, `ProjectInstruction`). Misplaced conditional objects are
rejected with `invalid_request`, and arguments must be JSON-serializable:
NaN/Inf, channels, functions, and cyclic values are rejected before a request
is sent.

```go
verdict, err := client.Guard.Decide(ctx, provon.GuardRequest{
	ConversationID: "session_123",
	ToolCall: provon.ToolCall{
		Kind:      provon.KindMCP,
		Name:      "mcp__github__search",
		MCP:       &provon.McpTarget{Server: "github", Tool: "search", Connector: "github"},
		Arguments: map[string]any{"query": "repo:provon"},
	},
})
```

## Host policy: failure handling and ask

`OnFailure` controls request-level failures (transport errors, non-2xx
responses, malformed responses, session store failures); `OnAsk` controls how
a server `ask` is surfaced.

```go
verdict, err := client.Guard.Decide(ctx, request, provon.GuardOptions{
	OnFailure: provon.FailureClosed, // override client FailureHandling
	OnAsk:     provon.AskPolicyReturn, // AskPolicyDeny default; AskPolicyReturn keeps "ask"
})
```

| Setting                             | Values                    | Behavior                                                    |
| ----------------------------------- | ------------------------- | ----------------------------------------------------------- |
| `WithFailureHandling` (client)      | `FailureThrow` (default)  | Return `*provon.Error` on transport/API failure             |
|                                     | `FailureOpen`             | Return `DecisionAllow` with `Failed=true`, `Evaluation=nil` |
|                                     | `FailureClosed`           | Return `DecisionDeny` with `Failed=true`, `Evaluation=nil`  |
| `GuardOptions.OnFailure` (per call) | same as client default    | Overrides the client default for one call                   |
| `GuardOptions.OnAsk` (per call)     | `AskPolicyDeny` (default) | Downgrade server `ask` to `deny`                            |
|                                     | `AskPolicyReturn`         | Keep `DecisionAsk` (`Allowed` stays `false`)                |

Key rules:

- `401` / `403` / `413` always deny regardless of `OnFailure`.
- Caller errors (`invalid_configuration`, `invalid_request`, `aborted`) always
  return a Go error and are not subject to `OnFailure`.
- The SDK hashes the same normalized `ToolCall` it sends; a missing or
  mismatched echoed `ActionHash` denies with `action_hash_mismatch` and
  `Evaluation=nil`.
- `not_evaluated` is always `Failed=true`; `FailureClosed` turns it into
  `DecisionDeny`, and otherwise the server decision is kept. It is never a
  completed allow.
- `failed` / `timed_out` / `aborted` evaluations keep the server decision and
  flag `Failed=true`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST`, field `cursor`) is retried
  once without `cursor`.

## Sessions and conversation state

`GuardSession` keeps the durable state agent hooks otherwise keep in their
checkpoint file: the opaque cursor, delivered entry ids, retained root-user
instructions and sticky compaction flag.

```go
session, err := client.Guard.Session(provon.GuardSessionOptions{
	ConversationID: "session_123",
	Source:         provon.SourceClaude,
	Runtime:        &provon.RuntimeInfo{SandboxMode: provon.SandboxWorkspaceWrite, Network: provon.NetworkRestricted},
	Workspace:      &provon.WorkspaceInfo{CWD: "/repo", GitBranch: "main"},
})
if err != nil {
	return err
}

verdict, err := session.Decide(ctx, provon.SessionRequest{
	ToolCall: provon.ToolCall{
		Kind:      provon.KindShell,
		Name:      "Bash",
		Arguments: map[string]any{"command": "rm -rf build"},
	},
	Delta: []provon.TranscriptEntry{
		provon.UserMessage("Clean up the build directory.", provon.WithEntryID("msg_1")),
		provon.AssistantMessage("I will inspect it first.", provon.WithEntryID("msg_2")),
	},
})
```

`SessionRequest` omits `ConversationID`, `Cursor`, and
`RetainedUserInstructions`; the session fills them from stored state. Session
options (`Source`, `Runtime`, `Agent`, `Workspace`, `ProjectInstructions`) are
defaults that each `Decide` call can override.

State persists through a pluggable `GuardSessionStore` using compare-and-set
writes; the default `MemoryGuardSessionStore` is in-process:

```go
type GuardSessionStore interface {
	Load(conversationID string) (*provon.GuardSessionRecord, error)
	// Return true only when the stored revision still equals expectedRevision;
	// expectedRevision is nil on first create.
	Save(conversationID string, state provon.GuardSessionState, expectedRevision *int) (bool, error)
}
```

A stale revision returns `session_conflict`; store errors or invalid state
return `session_store_error`. Both are request failures, so `OnFailure` applies
(they return a Go error under the default `FailureThrow`). Decisions for the
same conversation are serialized within one client. Share a store through
`provon.WithSessionStore(store)` or per session for restarts and multiple
processes.

## Memories

`client.Memories` mirrors the memory routes:

```go
baseline, err := client.Memories.Context(ctx, provon.MemoryContextRequest{
	Layer: provon.MemoryLayerBaseline,
})
recall, err := client.Memories.Context(ctx, provon.MemoryContextRequest{
	Layer: provon.MemoryLayerRecall, // default
	Query: userPrompt,
})
if err == nil && recall.Context != nil {
	injectAdditionalContext(*recall.Context)
}

page, err := client.Memories.List(ctx, provon.MemoryListRequest{
	Kind:   provon.MemoryKindWorkflow,
	Status: "active",
})
if err == nil && len(page.Memories) > 0 {
	_, err = client.Memories.Update(ctx, page.Memories[0].ID, provon.MemoryUpdateRequest{
		Status: provon.MemoryStatusInvalid,
	})
}
```

| Method    | Route                           |
| --------- | ------------------------------- |
| `Context` | `GET /v1/memories/context`      |
| `List`    | `GET /v1/memories`              |
| `Search`  | `GET /v1/memories/search`       |
| `Sync`    | `POST /v1/memories/sync`        |
| `Get`     | `GET /v1/memories/:memoryId`    |
| `Update`  | `PATCH /v1/memories/:memoryId`  |
| `Delete`  | `DELETE /v1/memories/:memoryId` |

`Context` defaults to `MemoryLayerRecall`, `limit=8` for recall, truncates
`Query` to 200 characters and defaults the request timeout to 4 seconds.
`Update` sends `Title: provon.NullString()` as `title: null` and
`Title: provon.SomeString("Release")` as a value. Pass
`provon.ProjectOptions{ProjectID: "proj_1"}` for the project-qualified route.
Responses are strictly validated; API and transport errors return
`*provon.Error`.

## Traces

`client.Traces` covers OTLP trace ingest and trace reads:

```go
ingested, err := client.Traces.Ingest(ctx, otlpExport) // provon.OtlpTraceExport

ingested, err = client.Traces.IngestBytes(ctx, gzipped, provon.IngestBytesOptions{
	ContentType:     "application/x-protobuf",
	ContentEncoding: "gzip",
})

page, err := client.Traces.List(ctx, provon.TraceListRequest{
	Query:      "checkout",
	SearchType: []provon.TraceSearchType{provon.TraceSearchSpanName, provon.TraceSearchContent},
})
overview, err := client.Traces.Get(ctx, page.Traces[0].TraceID, provon.TraceOverviewRequest{})
limit := 100
spans, err := client.Traces.Spans(ctx, overview.Summary.TraceID, provon.TraceSpansRequest{Limit: &limit})
```

`Ingest` returns `TraceIngestResult{PartialSuccess, Queued, JobID}`.
`IngestBytes` accepts OTLP JSON or protobuf bytes and an optional
`ContentEncoding` (`identity`, `gzip`, `deflate`). `List` supports `Limit`
1–500, `Cursor`, `Query`, `SearchType`, `Level`, `Issue`, `Filter`, and `Range`;
`Get` and `Spans` accept `Limit` and `Cursor`. A missing trace makes `Get`
return `*provon.Error` with code `TRACE_NOT_FOUND` and status `404`;
`overview.Summary` is always present. Read calls accept `ProjectOptions` for the
project-qualified route.

## Per-call options and context

`GuardOptions` carries per-call options:

```go
disabled := false
verdict, err := client.Guard.Decide(ctx, request, provon.GuardOptions{
	ProjectID:      "proj_123",
	TraceID:        "0123456789abcdef0123456789abcdef", // x-otel-trace-id
	ParentSpanID:   "0123456789abcdef", // x-otel-parent-span-id
	Headers:        map[string]string{"x-call": "1"},
	RecordDecision: &disabled,
	OnFailure:      provon.FailureClosed,
	OnAsk:          provon.AskPolicyReturn,
})
```

`Memories` and `Traces` read methods accept `ProjectOptions` (`ProjectID`,
`Headers`); `Traces.Ingest` accepts `RequestOptions` (`Headers`). Per-call
deadlines and cancellation use `context.Context`; the client timeout composes
with caller deadlines.

## Result fields

`verdict.Evaluation` projects the `POST /v1/guard` response:

| Field                                                           | Meaning                                                               |
| --------------------------------------------------------------- | --------------------------------------------------------------------- |
| `Decision`                                                      | Server decision: `allow`, `deny`, or `ask`.                           |
| `Allowed`                                                       | `true` only when `Status == StatusCompleted` and decision is `allow`. |
| `Status`                                                        | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.    |
| `Cursor`                                                        | `*string` watermark to echo next call, or `nil`.                      |
| `DecisionSource`                                                | `rule`, `model`, `fallback`, or `none`.                               |
| `WouldBlock` / `WouldAsk`                                       | Enforcement-equivalent results (relevant for per-rule audit actions). |
| `Assessment`                                                    | `Outcome`, `RiskLevel`, `UserAuthorization`, `PDeny`, `Rationale`.    |
| `Rule`                                                          | Deciding `*RuleDetail` or `nil`.                                      |
| `Failure`                                                       | `*EvaluationFailure` (`Kind`, `Retryable`, `Message`) or `nil`.       |
| `Mode`                                                          | `off` or `enforce` (audit is a per-rule action, not a project mode).  |
| `EvaluationID`, `CallID`, `ActionHash`, `Matched`, `DurationMS` | Identity/timing facts.                                                |
| `NotEvaluatedReason`                                            | Present when `Status == StatusNotEvaluated`.                          |

## Errors

Every failure is a `*provon.Error` with a stable `Code`:

```go
verdict, err := client.Guard.Decide(ctx, request)
if err != nil {
	var provonErr *provon.Error
	if errors.As(err, &provonErr) {
		fmt.Println(provonErr.Code, provonErr.Status, provonErr.Field, provonErr.Message)
	}
}
```

- SDK-level codes: `invalid_configuration`, `invalid_request`, `aborted`,
  `timeout`, `network_error`, `invalid_response`, `session_conflict`,
  `session_store_error`.
- API errors carry the server code, for example `INVALID_GUARD_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, or
  `SETTINGS_UNAVAILABLE`; `Status` holds the HTTP status and `Field` the
  rejected request field when reported.
- `errors.Is(err, context.Canceled)` and `errors.Is(err, context.DeadlineExceeded)`
  still work through `Error.Unwrap`.
- With the default `FailureThrow`, `Guard.Decide` returns the error on
  transport/API failures; `FailureOpen` and `FailureClosed` return a
  `GuardVerdict` instead. Caller errors always return an error. `Memories` and
  `Traces` always return an error.

## Raw envelope

`client.Guard.DecideEnvelope(ctx, envelope, options...)` sends an already
assembled camelCase guard envelope (`map[string]any`). It still validates the
envelope, verifies the action hash, and applies the same `OnFailure` / `OnAsk`
policy. Prefer `Guard.Decide` for typed requests.

## Next

<CardGrid columns="2">
  <Card title="TypeScript SDK" icon="terminal" href="./typescript-sdk.md" desc="The same workflow in TypeScript."/>
  <Card title="Python SDK" icon="database" href="./python-sdk.md" desc="The same workflow in Python."/>
</CardGrid>
