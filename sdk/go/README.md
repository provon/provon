# Provon Go SDK

Official Go client for the [Provon](https://provon.dev) Guardrail Evaluation
API. Evaluate or enforce a tool call **before** an agent executes it and get a
synchronous `allow` / `deny` / `ask` decision.

The SDK is the sole supported integration path for Go agent runtimes: it
covers the full Guard request contract, the CLI agent-hooks fail-mode and
enforcement semantics, durable conversation state with `GuardSession`, decision
recording, and project memory context. Do not reimplement `POST /v1/guard` or
hook checkpoint logic by hand.

- Requires Go 1.22+
- **Zero runtime dependencies** — only the Go standard library
- No network access is needed to run the test suite (`httptest`)

## Installation

```bash
go get github.com/provon/provon/sdk/go@latest
```

Import it as:

```go
import "github.com/provon/provon/sdk/go"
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
	client, err := provon.NewClient(
		os.Getenv("PROVON_API_KEY"),
	)
	if err != nil {
		panic(err)
	}

	enforced := client.EnforceToolCall(context.Background(), provon.EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_01J9Z8",
		Kind:           provon.KindShell, // defaults to provon.KindNativeTool
		Arguments:      map[string]any{"command": "npm test"},
		Delta: []provon.ConversationMessage{
			{ID: "msg_1", Role: provon.RoleUser, Content: "Run the test suite"},
		},
	})
	if !enforced.Allowed() {
		panic(fmt.Sprintf("blocked: %s", enforced.Reason))
	}

	fmt.Println(enforced.Decision) // "allow" | "deny" | "ask"
}
```

`EvaluateToolCall` returns the raw `*EvaluateResult` plus an error;
`EnforceToolCall` applies the configured fail mode, action-hash verification,
status handling and ask policy, and returns an `EnforcementResult` without a Go
error for transport or policy failures.

The request is incremental: keep a stable `ConversationID`, send only the new
entries in `Delta`, and pass the previous response's opaque `Cursor` (or let
`GuardSession` own it). Direct human messages are authoritative authorization
evidence and are tagged `source: "root_user"`. Parent-agent or automation
messages must be sent through the raw `Evaluate` path with the correct source.

## Friendly API: `EvaluateToolCall`

```go
result, err := client.EvaluateToolCall(ctx, provon.EvaluateToolCallInput{
	Name:           "Bash",
	ConversationID: "conv_123",
	Cursor:         "cur_previous", // omit on the first request
	Kind:           provon.KindShell,
	Arguments:      map[string]any{"command": "rm -rf build"},
	CallID:         "call_2",
	CWD:            "/repo",
	Justification:  "The user asked to clean the build directory.",
	Source:         provon.SourceClaude, // claude | codex | cursor | opencode | dsh | pi
	Delta: []provon.ConversationMessage{
		{ID: "msg_1", Role: provon.RoleUser, Content: "Clean up the build directory."},
		{ID: "msg_2", Role: provon.RoleAssistant, Content: "I will inspect it first."},
	},
	RetainedUserInstructions: []string{"Do not touch migrations."},
	IsCompacted:              false,
	Runtime: &provon.RuntimePosture{
		SandboxMode:    provon.SandboxWorkspaceWrite,
		ApprovalPolicy: provon.ApprovalOnRequest,
		Network:        provon.NetworkRestricted,
	},
	Agent: &provon.AgentInfo{
		Origin:          provon.OriginMain,
		DelegationDepth: 0,
		AgentName:       "lead",
	},
	Workspace: &provon.WorkspaceInfo{
		CWD:       "/repo",
		GitBranch: "feat/clean-build",
	},
	ProjectInstructions: []provon.ProjectInstructionInput{
		{Path: "/repo/AGENTS.md", Text: "Confirm before deletion."},
	},
})
```

The friendly delta is mapped to the server request shape automatically:

- `{Role: provon.RoleUser, Content: ...}` → `{"kind":"user","source":"root_user","text":...}`
- `{Role: provon.RoleAssistant, Content: ...}` → `{"kind":"assistant","text":...}`
- An optional stable `ID` is forwarded as the entry `id`.

The `Kind` values are `KindShell`, `KindFileWrite`, `KindNetwork`, `KindMCP`,
`KindTerminalInput`, `KindPermissions`, and `KindNativeTool` (the default). Use
`KindNativeTool` only when no more specific kind fits.

### Conditional tool-call targets

`EvaluateToolCallInput` and `PendingToolCall` carry the full Guard request
contract:

| Field                | Type             | Notes                                                                                        |
| -------------------- | ---------------- | -------------------------------------------------------------------------------------------- |
| `MCP`                | `*McpTarget`     | Required when `Kind` is `KindMCP`: `Server`, optional `Tool` and `Connector`.                |
| `Network`            | `*NetworkTarget` | Required when `Kind` is `KindNetwork`: `Host`, optional `Protocol`, `TriggerCallID`, `Port`. |
| `Files`              | `[]string`       | Target paths for `KindFileWrite`.                                                            |
| `ArgumentsTruncated` | `bool`           | Set when the caller truncated arguments before sending.                                      |

Misplaced or missing conditional objects are rejected by the server with `400`.

`BuildEvaluationRequest` is a pure exported helper that maps
`EvaluateToolCallInput` onto `EvaluationRequest` without sending a request.
`ActionHash(kind, name, arguments)` computes the same `sha256:` action identity
the server uses to bind a decision to the reviewed action.

## Raw envelope: `Evaluate`

If you already build the complete evidence envelope (for example with
`tool_call`/`tool_output` transcript entries, non-root user sources, or
conditional target blocks), send it directly:

```go
result, err := client.Evaluate(ctx, provon.EvaluationRequest{
	ConversationID: "conv_123",
	Cursor:         "cur_previous",
	Source:         provon.SourceDSH,
	Delta: []provon.TranscriptEntry{
		{ID: "entry_1", Kind: "user", Source: string(provon.UserSourceRootUser), Text: "List the directory."},
	},
	ToolCall: provon.PendingToolCall{
		Kind:      provon.KindShell,
		Name:      "Bash",
		Arguments: map[string]any{"command": "ls"},
	},
})
```

The envelope is posted unchanged to `POST /v1/guard`.

## Enforce with fail mode

`Enforce` / `EnforceToolCall` mirror the installed agent hooks runtime and
convert one evaluation or failure into the final host action:

```go
enforced := client.EnforceToolCall(ctx, input, provon.CallOptions{
	OnAsk: provon.AskPolicyDeny, // zero value; AskPolicyReturn surfaces "ask"
})
if !enforced.Allowed() {
	return fmt.Errorf("blocked by Provon: %s", enforced.Reason)
}
```

`EnforcementResult`:

| Field       | Meaning                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Decision`  | Final `allow`, `deny`, or `ask` after fail mode, status handling and ask policy.                                                                                                |
| `Reason`    | Client-safe explanation for the final decision.                                                                                                                                 |
| `Failed`    | True when evaluation did not complete cleanly (transport/API failure, `401`/`403`/`413`, `not_evaluated`, hash mismatch, or failed/timed-out/aborted review).                   |
| `Status`    | Server status when a result is present; otherwise a stable descriptive status such as `unavailable`, `api_error`, `invalid_response`, or the HTTP code for auth/413 rejections. |
| `Result`    | The underlying `*EvaluateResult`, when the HTTP response decoded.                                                                                                               |
| `Error`     | The underlying `*provon.Error`, when an API or transport error occurred.                                                                                                        |
| `Allowed()` | True only when the final `Decision` is `allow`.                                                                                                                                 |

Semantics:

- **Transport / API / timeout / decode errors** use the client `FailMode`:
  `FailModeOpen` (default) allows with `Failed=true` and an empty reason;
  `FailModeClosed` denies with the error message.
- **`401` / `403` / `413`** always deny regardless of fail mode. Auth failures
  use the API error message; an oversized request reports the server message or
  `"Tool call is too large for guardrail evaluation."`.
- **Action hash** — the echoed `actionHash` must equal `ActionHash` over the
  submitted tool call (`kind`, trimmed `name`, arguments or `{}`). Missing or
  mismatched hashes deny with `"Provon guard returned a decision for a different action."`.
- **`not_evaluated`** is never treated as a completed allow: `Failed=true`;
  closed mode denies (using the server reason or
  `"Guardrail evaluation did not run."`), open mode keeps the server decision.
- **`failed` / `timed_out` / `aborted`** set `Failed=true` and honor the
  project failure-policy decision, falling back to `failure.message` when the
  top-level reason is empty.
- **`ask`** is downgraded to `deny` by default (fallback reason
  `"Confirmation required before running this tool call."`); pass
  `CallOptions{OnAsk: AskPolicyReturn}` to keep `ask` for a host that has a
  confirmation UI.
- **Rejected cursor** (`400 INVALID_GUARD_REQUEST`, field `cursor`) with a
  non-empty cursor is cleared and retried once without the cursor.

## Sessions and conversation state

`GuardSession` owns the state that agent hooks otherwise keep in their
checkpoint file: the opaque cursor, delivered entry ids, retained root-user
instructions, generated entry sequence and sticky compaction flag.

```go
store := provon.NewMemoryGuardSessionStore() // or implement GuardSessionStore
session, err := provon.NewGuardSession(client, provon.GuardSessionOptions{
	ConversationID: "session_123",
	Source:         "claude",
	Store:          store,
	Runtime:        &provon.RuntimePosture{SandboxMode: provon.SandboxWorkspaceWrite},
	Workspace:      &provon.WorkspaceInfo{CWD: "/repo", GitBranch: "main"},
})
if err != nil {
	return err
}

result, err := session.EvaluateToolCall(ctx, provon.GuardSessionInput{
	Name:      "Bash",
	Kind:      provon.KindShell,
	Arguments: map[string]any{"command": "rm -rf build"},
	Delta: []provon.TranscriptEntry{
		{ID: "msg_1", Kind: "user", Source: string(provon.UserSourceRootUser), Text: "Clean up the build directory."},
		{ID: "msg_2", Kind: "assistant", Text: "I will inspect it first."},
	})
```

`GuardSession` behavior mirrors the hook runtime:

- Already-delivered delta entry ids in `state.DeliveredIDs` are filtered, so
  callers can resend the recent transcript window.
- Entries without an `ID` receive a stable generated id
  (`sdk:<n>`); the sequence advances only after a successful
  evaluation, so a retry of the same input reuses the same ids.
- `root_user` entries contribute trimmed, tail-bounded (2,000 characters) root
  instructions; the previous instructions are re-sent as
  `RetainedUserInstructions` (last 8), and new ones are appended after success.
- `IsCompacted` is sticky: once a successful call sets it, later requests carry
  `isCompacted: true` until a new session/conversation starts.
- On a rejected cursor, the session saves the state with `Cursor` cleared
  (preserving everything else), retries once without the cursor, and persists
  the new cursor, delivered ids, root instructions and compaction flag after
  success.
- `GuardSessionInput` supports the full pending tool-call contract (`MCP`,
  `Network`, `Files`, `ArgumentsTruncated`) and per-call overrides for
  `Runtime`, `Agent`, `Workspace` and `ProjectInstructions`.

`GuardSession.EnforceToolCall` uses the same session flow and then classifies
the result with the client fail mode and `CallOptions.OnAsk`, including the
action-hash check against the submitted tool call.

State lives behind `GuardSessionStore`:

```go
type GuardSessionStore interface {
	Load(conversationID string) (*GuardSessionState, error)
	Save(conversationID string, state GuardSessionState) error
}
```

`MemoryGuardSessionStore` deep-copies state on load/save and is the default when
`Store` is nil. Save failures are non-fatal: the bounded window and stable entry
ids replay safely. Inject a durable store for restarts or multi-process hosts.

## Per-call options

`EvaluateWithOptions`, `EvaluateToolCallWithOptions`, `Enforce`,
`EnforceToolCall` and `GuardSession` accept `CallOptions` (the enforce helpers
and session methods accept it as an optional variadic argument):

```go
provon.CallOptions{
	TraceID:      traceID,      // x-otel-trace-id
	ParentSpanID: parentSpanID, // x-otel-parent-span-id
	Headers:      map[string]string{"x-request-id": "abc"},
	OnAsk:        provon.AskPolicyReturn,
}
```

Headers merge in order: `Authorization` / `Content-Type` / `Accept` /
`User-Agent`, then static client headers, then trace headers, then
`options.Headers`. When decision recording is enabled (the default), requests
carry `x-provon-record-decision: 1` unless a static or call header explicitly
sets that header. `WithRecordDecision(false)` suppresses it.

Per-call deadlines and cancellation use the standard `context.Context`; the
configured client timeout composes with caller deadlines.

## Memory context

`MemoryContext` fetches the bounded, pre-framed project memory block used by
agent hooks from the key-derived
`GET /v1/memories/context?layer=baseline|recall` route by default; an explicit
`ProjectID` / `WithProjectID` selects
`GET /v1/projects/:projectId/memories/context`.

```go
baseline, err := client.MemoryContext(ctx, provon.MemoryContextOptions{
	Layer: "baseline",
})
recall, err := client.MemoryContext(ctx, provon.MemoryContextOptions{
	Layer: "recall", // default
	Query: userPrompt,
})
if err == nil && recall != nil && recall.Context != nil {
	injectAdditionalContext(*recall.Context)
}
```

- Layer defaults to `recall`; only `baseline` and `recall` are accepted.
- Recall sends `limit=8` by default; baseline sends a limit only when `Limit`
  is provided. An explicit `Limit` is sent for either layer.
- `Query` is trimmed, capped to 200 characters, and sent as `q` only when
  non-empty.
- `ProjectID` overrides the client's static `WithProjectID` and switches to the
  project-qualified twin; without either, the key-derived public route is used.
  An invalid layer returns an `invalid_request` error before any request.
- Default timeout is 4 seconds; a shorter context deadline or explicit
  `MemoryContextOptions.Timeout` composes with it. `Headers` merge over static
  client headers; no `Content-Type` is sent.
- Non-2xx responses return `*provon.Error` from the API body; the JSON object
  is projected into `MemoryContext{Context, Memories, Raw}` with `Context ==
nil` when the server returns null, absent, or empty context.

Memory management and sync remain on the Memory REST API; this helper only
retrieves injection context.

## Result

`EvaluateToolCall`, `EvaluateWithOptions` and `Evaluate` return an
`*EvaluateResult` whose JSON fields use the server's camelCase names while Go
identifiers remain idiomatic:

| Field                | Go field             | Description                                                                   |
| -------------------- | -------------------- | ----------------------------------------------------------------------------- |
| `decision`           | `Decision`           | `allow`, `deny`, or `ask`.                                                    |
| `reason`             | `Reason`             | Client-safe explanation.                                                      |
| `evaluationId`       | `EvaluationID`       | Stable evaluation identity.                                                   |
| `status`             | `Status`             | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.            |
| `cursor`             | `Cursor`             | `*string` watermark to echo as `Cursor`; `nil` when the server sends null.    |
| `mode`               | `Mode`               | `off` or `enforce` (audit is a per-rule action, not a project mode).          |
| `callId`             | `CallID`             | Echo of the reviewed action id.                                               |
| `actionHash`         | `ActionHash`         | Server-computed hash of the action.                                           |
| `matched`            | `Matched`            | Whether a rule or assessment threshold matched.                               |
| `wouldBlock`         | `WouldBlock`         | Enforcement-equivalent block result (for example under an audit rule action). |
| `wouldAsk`           | `WouldAsk`           | Enforcement-equivalent ask result.                                            |
| `decisionSource`     | `DecisionSource`     | `rule`, `model`, `fallback`, or `none`.                                       |
| `assessment`         | `Assessment`         | `*Assessment` or `nil`.                                                       |
| `rule`               | `Rule`               | Deciding `*Rule` or `nil`.                                                    |
| `failure`            | `Failure`            | `*EvaluationFailure` or `nil`.                                                |
| `durationMs`         | `DurationMS`         | Server-side review time in milliseconds.                                      |
| `notEvaluatedReason` | `NotEvaluatedReason` | Present when `status` is `not_evaluated`.                                     |
| —                    | `Raw`                | The complete original JSON object (`map[string]any`).                         |

Convenience methods: `result.Allowed()` is true only when the server returned
`status: "completed"` and `decision: "allow"` (a `not_evaluated` or `failed`
response carrying `allow` is not a completed allow). `result.Denied()` and
`result.RequiresConfirmation()` are decision checks.

## Configuration

```go
client, err := provon.NewClient(
	os.Getenv("PROVON_API_KEY"),
	provon.WithBaseURL("https://api.provon.dev"), // default; self-hosted origin otherwise
	provon.WithTimeout(8*time.Second),            // default
	provon.WithHTTPClient(customHTTPClient),      // optional transport override
	provon.WithHeaders(map[string]string{"x-client": "agent"}), // static headers
	provon.WithFailMode(provon.FailModeOpen),     // default; or FailModeClosed
	provon.WithRecordDecision(true),              // default: x-provon-record-decision: 1
	// provon.WithProjectID("proj_123"),          // optional; selects project-qualified memory path
)
```

The key needs the `guard:invoke` capability; the default project key includes
it. A `Client` is safe for concurrent use and should be reused. `FailMode` must
be `open` or `closed`; an invalid value is rejected with
`invalid_configuration`.

## Error handling

Every failure from `Evaluate*`, `Enforce*` (via `EnforcementResult.Error`) and
`MemoryContext` is a `*provon.Error` with a stable `Code`:

```go
result, err := client.EvaluateToolCall(ctx, input)
if err != nil {
	var provonErr *provon.Error
	if errors.As(err, &provonErr) {
		fmt.Println(provonErr.Code, provonErr.Status, provonErr.Field, provonErr.Message)
	}
	// Apply your fail mode here, or call EnforceToolCall.
}
```

- SDK-level codes: `timeout`, `network_error`, `invalid_response`,
  `invalid_request`, `invalid_configuration`.
- API errors carry the server code, for example `INVALID_REQUEST`,
  `INVALID_GUARD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`,
  `GUARD_PAYLOAD_TOO_LARGE`, or `SETTINGS_UNAVAILABLE`. `Status` holds the HTTP
  status and `Field` the rejected request field when reported. Both the
  canonical `{"error":{"code","message","details":{"field"}}}` body and the
  flat `{"code","message"}` body are parsed.
- `errors.Is(err, context.DeadlineExceeded)` and
  `errors.Is(err, context.Canceled)` still work through `Error.Unwrap`.
- A server-side evaluation that finishes with `status: "failed"` or
  `"timed_out"` is still a successful HTTP response and is returned as a
  result, so inspect `Status` and `Failure` (or use `Enforce*`).

## Development / tests

```bash
go vet ./...
go test -race -count=1 ./...
```

Tests use `net/http/httptest` and make no real network requests.

## License

MIT
