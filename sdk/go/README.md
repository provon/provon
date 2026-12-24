# Provon Go SDK

The official Go client for the [Provon](https://provon.dev) public HTTP API.
Methods are grouped by HTTP route family on the client:

- `client.Guard` — synchronous **allow**, **deny**, or **ask** decisions for a
  pending tool call (`POST /v1/guard`) and `GuardSession`.
- `client.Memories` — project memory context and memory records
  (`/v1/memories...`).
- `client.Traces` — OTLP trace ingest and trace reads (`/v1/traces...`).

It ships with the complete pending-tool-call contract, conversation session
state, host failure and ask policies, decision evidence headers, and strict
response validation. Guard and memory/trace read options accept `ProjectID` to
target the `/v1/projects/:projectId/...` route where the API provides one.

- Requires Go 1.22+
- **Zero runtime dependencies** — only the Go standard library
- No network access is needed to run the test suite (`httptest`)

## Installation

```bash
go get github.com/provon/provon/sdk/go@latest
```

Import it as:

```go
import provon "github.com/provon/provon/sdk/go"
```

## Quick start

```go
package main

import (
	"context"
	"fmt"
	"os"

	provon "github.com/provon/provon/sdk/go"
)

func main() {
	client, err := provon.NewClient(os.Getenv("PROVON_API_KEY"))
	if err != nil {
		panic(err)
	}

	verdict, err := client.Guard.Decide(context.Background(), provon.GuardRequest{
		ConversationID: "conv_01J9Z8",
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
	if err != nil {
		panic(err)
	}
	if !verdict.Allowed {
		panic(fmt.Sprintf("blocked by Provon: %s", verdict.Reason))
	}
	// verdict.Decision == provon.DecisionAllow — run the tool.
}
```

Your project API key needs the capabilities for the routes you call:
`guard:invoke` for decisions, `memory:read` / `memory:write` for memories, and
`telemetry:ingest` / `telemetry:read` for traces. A default project key includes
the guard and read capabilities.

## Guard decisions

`client.Guard.Decide(ctx, request, options...)` is the single guard entry point.
It validates and normalizes the request once, calls `POST /v1/guard`, verifies
the echoed action hash, applies host policy, and returns a `GuardVerdict`:

| Field        | Meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `Decision`   | Final host decision: `DecisionAllow`, `DecisionDeny`, or `DecisionAsk`.   |
| `Allowed`    | `true` only when `Decision == DecisionAllow`.                             |
| `Failed`     | `true` when the evaluation or request did not complete cleanly.           |
| `Reason`     | Client-safe explanation, or `""`.                                         |
| `Evaluation` | `*GuardEvaluation` projection, or `nil` on request failure/hash mismatch. |
| `Error`      | `*provon.Error` for handled request failures.                             |

### Host policy

`OnFailure` controls request-level failures (transport errors, non-2xx
responses, malformed responses, session store failures). `OnAsk` controls how a
server `ask` is surfaced:

```go
verdict, err := client.Guard.Decide(ctx, request, provon.GuardOptions{
	OnFailure: provon.FailureClosed, // FailureThrow (default) | FailureOpen | FailureClosed
	OnAsk:     provon.AskPolicyReturn, // AskPolicyDeny (default) | AskPolicyReturn
})
```

- `FailureThrow` (default) returns the request error (`*provon.Error`).
- `FailureOpen` returns `DecisionAllow`, `Allowed: true`, `Failed: true`,
  `Evaluation: nil`.
- `FailureClosed` returns `DecisionDeny`, `Failed: true`, `Evaluation: nil`.
- `401` / `403` / `413` always deny regardless of `OnFailure`.
- Caller errors (`invalid_configuration`, `invalid_request`, `aborted`) always
  return a Go error and are not subject to `OnFailure`.
- Action hash: the SDK hashes the same normalized `ToolCall` it sends. A
  missing or mismatched hash denies with `action_hash_mismatch` and
  `Evaluation: nil`.
- `not_evaluated` is always `Failed: true`; `FailureClosed` turns it into
  `DecisionDeny` while `FailureOpen` / `FailureThrow` keeps the server decision.
  It is never a completed allow (`Evaluation.Allowed` stays `false`).
- `failed` / `timed_out` / `aborted` evaluations keep the server's decision and
  flag `Failed: true`.
- A rejected cursor (`400 INVALID_GUARD_REQUEST`, field `cursor`) is retried
  once without `cursor`.
- `AskPolicyDeny` (default) downgrades a server `ask` to `deny`;
  `AskPolicyReturn` preserves `DecisionAsk` (`Allowed` stays `false`).

## Full tool-call contract

All pending tool-call kinds and conditional fields are typed:

```go
verdict, _ := client.Guard.Decide(ctx, provon.GuardRequest{
	ConversationID: "conv_123",
	ToolCall: provon.ToolCall{
		Kind:      provon.KindMCP,
		Name:      "mcp__github__search",
		MCP:       &provon.McpTarget{Server: "github", Tool: "search", Connector: "github"},
		Arguments: map[string]any{"query": "repo:provon"},
	},
})

port := 443
verdict, _ = client.Guard.Decide(ctx, provon.GuardRequest{
	ConversationID: "conv_123",
	ToolCall: provon.ToolCall{
		Kind:      provon.KindNetwork,
		Name:      "fetch_url",
		Network:   &provon.NetworkTarget{Host: "example.com", Protocol: "https", Port: &port},
		Arguments: map[string]any{"url": "https://example.com"},
	},
})

verdict, _ = client.Guard.Decide(ctx, provon.GuardRequest{
	ConversationID: "conv_123",
	ToolCall: provon.ToolCall{
		Kind:               provon.KindFileWrite,
		Name:               "Write",
		Files:              []string{"/repo/src/index.ts"},
		ArgumentsTruncated: false,
		Arguments:          map[string]any{"path": "/repo/src/index.ts"},
	},
})
```

Kinds: `KindShell`, `KindFileWrite`, `KindNetwork`, `KindMCP`,
`KindTerminalInput`, `KindPermissions`, `KindNativeTool`. `KindMCP` requires
`MCP`, `KindNetwork` requires `Network`, and `Files` applies only to
`KindFileWrite`; misplaced conditional objects are rejected with
`invalid_request`. Arguments must be JSON-serializable: NaN/Inf, channels,
functions, and cyclic values are rejected before a request is sent.

## Transcript entries

`Delta` accepts typed `TranscriptEntry` values or the helpers:

```go
provon.UserMessage("Clean up the build directory.", provon.WithEntryID("msg_1"))
provon.UserMessage("Forwarded by the parent agent", provon.WithMessageSource(provon.UserSourceParentAgent))
provon.AssistantMessage("I will inspect it first.", provon.WithEntryID("msg_2"))
```

Entries without an `ID` receive a stable generated id (`sdk:<n>` in sessions)
that stays the same across retries of the same failed call. Only `user` entries
with `Source: provon.UserSourceRootUser` authorize actions.

## Configuration

```go
client, err := provon.NewClient(
	os.Getenv("PROVON_API_KEY"),                       // required
	provon.WithBaseURL("https://api.provon.dev"),      // default; self-hosted origin otherwise
	provon.WithTimeout(8*time.Second),                 // default; non-positive disables the SDK deadline
	provon.WithHTTPClient(customHTTPClient),           // optional transport override
	provon.WithHeaders(map[string]string{"x-env": "prod"}),
	provon.WithFailureHandling(provon.FailureThrow),   // default | FailureOpen | FailureClosed
	provon.WithRecordDecision(true),                   // default: x-provon-record-decision: 1
	provon.WithSessionStore(store),                    // optional default GuardSessionStore
)
```

## Per-call options and context

`GuardOptions` carries per-call options:

```go
disabled := false
verdict, err := client.Guard.Decide(ctx, request, provon.GuardOptions{
	ProjectID:      "proj_123",                    // /v1/projects/:projectId/guard
	TraceID:        "0123456789abcdef0123456789abcdef", // x-otel-trace-id
	ParentSpanID:   "0123456789abcdef",            // x-otel-parent-span-id
	Headers:        map[string]string{"x-call": "1"},
	RecordDecision: &disabled,                     // disable recording for this call
	OnFailure:      provon.FailureClosed,
	OnAsk:          provon.AskPolicyReturn,
})
```

`client.Memories` and `client.Traces` read methods accept `ProjectOptions`
(`ProjectID`, `Headers`); `Traces.Ingest` accepts `RequestOptions` (`Headers`).
Per-call deadlines and cancellation use `context.Context`; the client timeout
composes with caller deadlines.

## Sessions and conversation state

`GuardSession` keeps the durable state agent hooks otherwise keep in their
checkpoint file:

- opaque server `cursor`;
- stable delivered entry ids, so callers can pass the recent transcript window
  idempotently;
- retained root-user instructions re-attested each turn;
- sticky compaction flag.

Create one with `client.Guard.Session(...)`:

```go
session, err := client.Guard.Session(provon.GuardSessionOptions{
	ConversationID: "conv_01J9Z8",
	Source:         provon.SourceClaude,
	Runtime:        &provon.RuntimeInfo{SandboxMode: provon.SandboxWorkspaceWrite, Network: provon.NetworkRestricted},
	Workspace:      &provon.WorkspaceInfo{CWD: "/repo"},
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
baseline, err := client.Memories.Context(ctx, provon.MemoryContextRequest{Layer: provon.MemoryLayerBaseline})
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

Methods: `Context`, `List`, `Search`, `Sync`, `Get`, `Update`, `Delete`.
`Context` defaults to `layer: recall`, `limit: 8` for recall, truncates `Query`
to 200 characters, and defaults the request timeout to 4 seconds. Pass
`provon.ProjectOptions{ProjectID: "proj_1"}` for the project-qualified route.
API and transport errors return `*provon.Error`; responses are strictly
validated. For `Update`, `Title: provon.NullString()` sends `title: null` and
`Title: provon.SomeString("Release")` sets it.

## Traces

`client.Traces` covers OTLP trace ingest and trace reads:

```go
export := provon.OtlpTraceExport{
	ResourceSpans: []provon.OtlpResourceSpans{{
		Resource: provon.OtlpResource{},
		ScopeSpans: []provon.OtlpScopeSpans{{
			Scope: provon.OtlpScope{Name: "my-agent"},
			Spans: []provon.OtlpSpan{{ /* ... */ }},
		}},
	}},
}
ingested, err := client.Traces.Ingest(ctx, export)

// Or upload already encoded OTLP JSON / protobuf bytes.
ingested, err = client.Traces.IngestBytes(ctx, gzipped, provon.IngestBytesOptions{
	ContentType:     "application/x-protobuf",
	ContentEncoding: "gzip",
})

list, err := client.Traces.List(ctx, provon.TraceListRequest{
	Query:      "checkout",
	SearchType: []provon.TraceSearchType{provon.TraceSearchSpanName, provon.TraceSearchContent},
})
overview, err := client.Traces.Get(ctx, list.Traces[0].TraceID, provon.TraceOverviewRequest{})
limit := 100
spans, err := client.Traces.Spans(ctx, overview.Summary.TraceID, provon.TraceSpansRequest{Limit: &limit})
```

`Ingest` returns `TraceIngestResult{PartialSuccess, Queued, JobID}`.
`IngestBytes` accepts OTLP JSON or protobuf bytes and an optional
`ContentEncoding` (`identity`, `gzip`, `deflate`). `List` supports `Limit`
1–500, `Cursor`, `Query`, `SearchType`, `Level`, `Issue`, `Filter`, and `Range`;
`Get` and `Spans` accept `TraceOverviewRequest` / `TraceSpansRequest`
(`Limit`, `Cursor`). A missing trace makes `Get` return a `*provon.Error`
with code `TRACE_NOT_FOUND` and status `404`; `overview.Summary` is always
present. Read calls accept `ProjectOptions` for the project-qualified route.

## Trace evidence and decision recording

Guard requests send `x-provon-record-decision: 1` by default so Provon records
one `provon.guard.tool_call` span for every decision (including `allow`) in
Traces. Pass `TraceID` / `ParentSpanID` to join your host trace; otherwise the
server derives a deterministic trace id per conversation. `Guard` does not
upload full session traces — use `client.Traces.Ingest` or your OTel SDK.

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

`not_evaluated` is not a completed allow: `Evaluation.Allowed` is `false`, and
`Guard.Decide` sets `verdict.Failed` and applies `OnFailure`.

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
  `SETTINGS_UNAVAILABLE`. `Status` holds the HTTP status and `Field` the
  rejected request field when reported.
- `errors.Is(err, context.Canceled)` and `errors.Is(err, context.DeadlineExceeded)`
  still work through `Error.Unwrap`.

With the default `WithFailureHandling(provon.FailureThrow)`, `Guard.Decide`
returns the error on transport/API failures; `FailureOpen` and `FailureClosed`
return a `GuardVerdict` instead. Caller errors always return an error.
`Memories` and `Traces` always return an error.

## Raw envelope

`client.Guard.DecideEnvelope(ctx, envelope, options...)` sends an already
assembled camelCase guard envelope (`map[string]any`). It still validates the
envelope, verifies the action hash, and applies the same failure/ask policy.
Prefer `Guard.Decide` for typed requests.

## Development / tests

```bash
go vet ./...
go test -race -count=1 ./...
```

Tests use `net/http/httptest` and make no real network requests.

## License

MIT
