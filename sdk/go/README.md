# Provon Go SDK

Official Go client for the [Provon](https://provon.dev) Guardrail Evaluation
API. Evaluate a tool call **before** an agent executes it and get a synchronous
`allow` / `deny` / `ask` decision.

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

	result, err := client.EvaluateToolCall(context.Background(), provon.EvaluateToolCallInput{
		Name:           "bash",
		ConversationID: "conv_01J9Z8",
		Kind:           provon.KindShell, // defaults to provon.KindNativeTool
		Arguments:      map[string]any{"command": "npm test"},
		Delta: []provon.ConversationMessage{
			{ID: "msg_1", Role: provon.RoleUser, Content: "Run the test suite"},
		},
	})
	if err != nil {
		panic(err)
	}

	fmt.Println(result.Decision) // "allow" | "deny" | "ask"
	fmt.Println(result.Reason)
	if result.Cursor != nil {
		fmt.Println(*result.Cursor) // echo as Cursor on the next delta
	}
}
```

The request is incremental: keep a stable `ConversationID`, send only the new
entries in `Delta`, and pass the previous response's opaque `Cursor`. The SDK
does not persist cursors — the caller/hook owns them.

Map the decision to your host's action flow:

```go
switch {
case result.Denied():
	return fmt.Errorf("blocked by Provon: %s", result.Reason)
case result.RequiresConfirmation():
	// Route through your host's confirmation UI. Hosts without one must deny.
	if err := confirmWithUser(result.Reason); err != nil {
		return err
	}
}

// result.Allowed() — run the tool call.
```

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

The friendly delta is mapped to the server wire shape automatically:

- `{Role: provon.RoleUser, Content: ...}` → `{"kind":"user","source":"root_user","text":...}`
- `{Role: provon.RoleAssistant, Content: ...}` → `{"kind":"assistant","text":...}`
- An optional stable `ID` is forwarded as the entry `id`.

Direct human messages are the authoritative authorization evidence, so they are
tagged `root_user`. Parent-agent or automation messages should be sent through
the raw `Evaluate` method with the correct source.

The `Kind` values are `KindShell`, `KindFileWrite`, `KindNetwork`, `KindMCP`,
`KindTerminalInput`, `KindPermissions`, and `KindNativeTool` (the default). Use
`KindNativeTool` only when no more specific kind fits.

`BuildEvaluationRequest` is a pure exported helper that performs the same
mapping without sending a request, useful for tests and host adapters.

## Raw envelope: `Evaluate`

If you already build the full evidence envelope (for example with
`tool_call`/`tool_output` transcript entries or conditional `mcp`/`network`
blocks), send it directly:

```go
result, err := client.Evaluate(ctx, provon.EvaluationRequest{
	Stage:          "tool_call_pre",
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

The envelope is posted unchanged to `POST /v1/eval`.

## Result

`EvaluateToolCall` and `Evaluate` return an `*EvaluateResult` whose JSON fields
use the server's canonical camelCase names while Go identifiers remain idiomatic:

| Field                | Go field             | Description                                                                |
| -------------------- | -------------------- | -------------------------------------------------------------------------- |
| `decision`           | `Decision`           | `allow`, `deny`, or `ask`.                                                 |
| `reason`             | `Reason`             | Client-safe explanation.                                                   |
| `evaluationId`       | `EvaluationID`       | Stable evaluation identity.                                                |
| `status`             | `Status`             | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.         |
| `cursor`             | `Cursor`             | `*string` watermark to echo as `Cursor`; `nil` when the server sends null. |
| `mode`               | `Mode`               | `off`, `audit`, or `enforce`.                                              |
| `callId`             | `CallID`             | Echo of the reviewed action id.                                            |
| `actionHash`         | `ActionHash`         | Server-computed hash of the action.                                        |
| `matched`            | `Matched`            | Whether a rule or assessment threshold matched.                            |
| `wouldBlock`         | `WouldBlock`         | Enforcement-equivalent block result (relevant in `audit` mode).            |
| `wouldAsk`           | `WouldAsk`           | Enforcement-equivalent ask result.                                         |
| `decisionSource`     | `DecisionSource`     | `rule`, `model`, `fallback`, or `none`.                                    |
| `assessment`         | `Assessment`         | `*Assessment` or `nil`.                                                    |
| `rule`               | `Rule`               | Deciding `*Rule` or `nil`.                                                 |
| `failure`            | `Failure`            | `*EvaluationFailure` or `nil`.                                             |
| `durationMs`         | `DurationMS`         | Server-side review time in milliseconds.                                   |
| `notEvaluatedReason` | `NotEvaluatedReason` | Present when `status` is `not_evaluated`.                                  |
| —                    | `Raw`                | The complete original JSON object (`map[string]any`).                      |

Convenience methods: `result.Allowed()`, `result.Denied()`,
`result.RequiresConfirmation()`.

> A `not_evaluated` response is **not** a policy allow. Treat it as unguarded
> only when your own risk posture permits it.

## Configuration

```go
client, err := provon.NewClient(
	os.Getenv("PROVON_API_KEY"),
	provon.WithBaseURL("https://api.provon.dev"), // default; use a self-hosted origin
	provon.WithTimeout(8*time.Second),            // default
	provon.WithHTTPClient(customHTTPClient),      // optional transport override
)
```

The key needs the `evaluations:invoke` capability; the default project key
includes it. A `Client` is safe for concurrent use and should be reused.

Every call takes a `context.Context`; the configured timeout is applied on top
of the passed context, so cancellation and deadlines compose with your own.

## Error handling

Every failure is a `*provon.Error` with a stable `Code`:

```go
result, err := client.EvaluateToolCall(ctx, input)
if err != nil {
	var provonErr *provon.Error
	if errors.As(err, &provonErr) {
		fmt.Println(provonErr.Code, provonErr.Status, provonErr.Field, provonErr.Message)
	}
	// Apply your fail mode here.
}
```

- SDK-level codes: `timeout`, `network_error`, `invalid_response`,
  `invalid_request`, `invalid_configuration`.
- API errors carry the server code, for example `INVALID_REQUEST`,
  `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, or `SETTINGS_UNAVAILABLE`.
  `Status` holds the HTTP status and `Field` the rejected request field when
  reported. Both the canonical `{"error":{"code","message","details":{"field"}}}`
  body and the flat `{"code","message"}` body are parsed.
- `errors.Is(err, context.DeadlineExceeded)` and
  `errors.Is(err, context.Canceled)` still work through `Error.Unwrap`.
- A server-side evaluation that finishes with `status: "failed"` or
  `"timed_out"` is still a successful HTTP response and is returned as a
  result, so inspect `Status` and `Failure` rather than relying on errors.

On timeout or network failure, apply an explicit fail mode for your risk
posture; high-risk actions should fail closed (deny) or move to confirmation.

## Development / tests

```bash
go vet ./...
go test -race -count=1 ./...
```

Tests use `net/http/httptest` and make no real network requests.

## License

MIT
