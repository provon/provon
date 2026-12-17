---
description: 'Install and use the official provon Go SDK to evaluate tool calls before execution, handle allow/deny/ask decisions, context timeouts, and errors.'
updated: 2026-12-12
---

# Go SDK

`github.com/provon/provon/sdk/go` is the official Go client for the Provon guard decision API.
It is a dependency-free client (Go 1.22+, standard library only) with a friendly
`EvaluateToolCall` helper and a raw `Evaluate` method for the full wire envelope.

## Install

```bash
go get github.com/provon/provon/sdk/go@latest
```

Import the package:

```go
import provon "github.com/provon/provon/sdk/go"
```

## Initialize

Create one client per project key and reuse it across calls; a `Client` is safe for concurrent
use:

```go
client, err := provon.NewClient(os.Getenv("PROVON_API_KEY"))
if err != nil {
    log.Fatal(err)
}
```

The base URL defaults to `https://api.provon.dev` and the timeout to 8 seconds. For a
self-hosted or local deployment use the functional options:

```go
client, err := provon.NewClient(
    os.Getenv("PROVON_API_KEY"),
    provon.WithBaseURL("http://127.0.0.1:3000"),
    provon.WithTimeout(8*time.Second),
)
```

The project key needs the `evaluations:invoke` capability, which the default key includes.

## Evaluate a tool call

`EvaluateToolCall` maps the friendly input to the canonical camelCase wire envelope and returns a typed
result:

```go
result, err := client.EvaluateToolCall(ctx, provon.EvaluateToolCallInput{
    ConversationID: "session_123",
    Name:           "Bash",
    Kind:           provon.KindShell, // defaults to provon.KindNativeTool
    Arguments:      map[string]any{"command": "rm -rf build"},
    CallID:         "call_2",
    CWD:            "/repo",
    Justification:  "The user asked to clean the build directory.",
    Delta: []provon.ConversationMessage{
        {Role: provon.RoleUser, Content: "Clean up the build directory."},
        {Role: provon.RoleAssistant, Content: "I will confirm the contents first."},
    },
})
if err != nil {
    // See error handling below.
    return err
}

switch {
case result.Denied():
    return fmt.Errorf("tool blocked: %s", result.Reason)
case result.RequiresConfirmation():
    // Route through your host's confirmation flow. Hosts without one must deny.
    if err := askUserForConfirmation(result.Reason); err != nil {
        return err
    }
}

// result.Allowed() — execute the tool.
```

Pass the full evidence set when available:

```go
result, err := client.EvaluateToolCall(ctx, provon.EvaluateToolCallInput{
    ConversationID: "session_123",
    Name:           "send_email",
    Kind:           provon.KindNetwork,
    Arguments:      map[string]any{"to": "team@example.com", "subject": "Deploy notes"},
    Source:         provon.SourceCodex, // claude | codex | cursor | opencode | dsh | pi
    CWD:            "/repo",
    Delta: []provon.ConversationMessage{
        {Role: provon.RoleUser, Content: "Send the deploy notes to the team."},
    },
    Runtime: &provon.RuntimePosture{
        SandboxMode: provon.SandboxWorkspaceWrite,
        Network:     provon.NetworkRestricted,
    },
    Agent: &provon.AgentInfo{
        Origin:          provon.OriginMain,
        DelegationDepth: 0,
    },
    Workspace: &provon.WorkspaceInfo{
        CWD:       "/repo",
        GitBranch: "feat/release",
    },
    ProjectInstructions: []provon.ProjectInstructionInput{
        {Path: "AGENTS.md", Text: "Do not email secrets."},
    },
})
```

## Delta format

The friendly `Delta` accepts only two roles for entries new since the last `Cursor`:

```go
[]provon.ConversationMessage{{Role: provon.RoleUser | provon.RoleAssistant, Content: "..."}}
```

Keep `ConversationID` stable and pass the previous response's `Cursor`. The SDK maps entries to the
wire contract automatically:

- `provon.RoleUser` → `{kind: "user", source: "root_user", text: ...}` — direct human input is
  treated as authoritative root-user evidence.
- `provon.RoleAssistant` → `{kind: "assistant", text: ...}`.

The server merges the delta with the durable trace window (trace ingestion is required). The
`Kind` values are `KindShell`, `KindFileWrite`, `KindNetwork`, `KindMCP`,
`KindTerminalInput`, `KindPermissions`, and `KindNativeTool` (the default). Use
`KindNativeTool` only when no more specific kind fits. For `tool_call`/`tool_output` history,
non-root sources such as `parent_agent` or `automation`, or compaction flags, use the raw
`Evaluate` method.

`provon.BuildEvaluationRequest(input)` performs the same mapping as a pure, exported function,
which is useful in tests or host adapters that inspect the exact payload.

## Result fields

`EvaluateToolCall` and `Evaluate` return an `*EvaluateResult` whose fields mirror the HTTP
response:

| Field                     | Meaning                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `Decision`                | Host action: `allow`, `deny`, or `ask` (`provon.Decision`).                                      |
| `Reason`                  | Client-safe explanation.                                                                         |
| `DecisionSource`          | `rule`, `model`, `fallback`, or `none`.                                                          |
| `ReviewID`                | Stable review identity for retries and support.                                                  |
| `Status`                  | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                               |
| `DurationMS`              | Server-side review time in milliseconds.                                                         |
| `Mode`                    | Project mode: `off`, `audit`, or `enforce`.                                                      |
| `WouldBlock` / `WouldAsk` | Enforcement-equivalent results, meaningful in `audit` mode.                                      |
| `Assessment`              | `*Assessment`: `Outcome`, `RiskLevel`, `UserAuthorization`, `PDeny`, `Rationale`, or `nil`.      |
| `Rule`                    | The deciding `*Rule` (`PluginID`, `Action`, `Location`, ...) or `nil`.                           |
| `Failure`                 | `*EvaluationFailure` (`Kind`, `Retryable`, `Message`) or `nil`.                                  |
| `NotEvaluatedReason`      | Present when `Status` is `not_evaluated`.                                                        |
| `Raw`                     | The original JSON object (`map[string]any`, numbers as `json.Number`) for forward compatibility. |

Convenience methods `Allowed()`, `Denied()`, and `RequiresConfirmation()` mirror the decision.
In `audit` mode the server returns `decision: "allow"` while `WouldBlock`/`WouldAsk` report what
enforcement would do. A `not_evaluated` result is not a policy allow.

## Raw envelope

If your host already builds the wire payload, post it unchanged with `Evaluate`:

```go
result, err := client.Evaluate(ctx, provon.EvaluationRequest{
    Stage:          "tool_call_pre",
    Source:         provon.SourceDSH,
    ConversationID: "session_123",
    Cursor:         previousCursor,
    ToolCall: provon.PendingToolCall{
        Kind:      provon.KindShell,
        Name:      "Bash",
        Arguments: map[string]any{"command": "ls"},
    },
    Delta: []provon.TranscriptEntry{
        {Kind: "user", Source: string(provon.UserSourceRootUser), Text: "List the directory."},
    },
})
```

`Evaluate` accepts the exact `POST /v1/eval` envelope; see the
[Guardrail Evaluation API](../api/guardrail-evaluation.md) for limits and field rules.

## Context, timeouts, and errors

Every call takes a `context.Context`; the configured `WithTimeout` deadline is combined with the
passed context, so caller cancellation and deadlines compose naturally.

Every failure is a `*provon.Error` carrying a stable `Code`:

```go
result, err := client.EvaluateToolCall(ctx, input)
if err != nil {
    var provonErr *provon.Error
    if errors.As(err, &provonErr) {
        fmt.Println(provonErr.Code, provonErr.Status, provonErr.Field, provonErr.Message)
    }
    // errors.Is(err, context.DeadlineExceeded) / context.Canceled also work.
    // Apply your fail mode here.
}
```

- SDK-level codes: `timeout`, `network_error`, `invalid_response`, `invalid_request`,
  `invalid_configuration`.
- API errors carry the server code, for example `INVALID_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`,
  `PAYLOAD_TOO_LARGE`, or `SETTINGS_UNAVAILABLE`; `Status` and `Field` are populated. Both the
  canonical `{"error":{"code","message","details":{"field"}}}` body and the flat
  `{"code","message"}` body are parsed.
- The default timeout is 8 seconds; set it slightly above the server review deadline and below
  your host's hook timeout. A timeout returns code `timeout` and wraps
  `context.DeadlineExceeded`.
- HTTP `401`/`403` reject with the server code; a missing or invalid key must always deny the
  action.
- A service-level evaluation failure can still return HTTP `200` with `status: "failed"` and a
  project failure-policy decision — inspect `Status` and `Failure`, and do not treat it as an
  automatic allow.
- Choose an explicit fail mode for transport errors: allow only when your risk posture permits,
  otherwise deny (fail closed) or route to confirmation. Installed hooks implement this with the
  `open`/`closed` setting described in [Agent Hooks](./agent-hooks.md#fail-mode).

## Relation to the HTTP API

The SDK is a thin client: it posts to `{baseUrl}/v1/eval` with
`Authorization: Bearer <apiKey>` and decodes the canonical camelCase response into typed Go structs. You
can replicate every call with curl; see the [HTTP API overview](./guard-api.md). The SDK is a
guard-decision client and does not proxy model traffic; model-backed checks run server-side from
the model configured in Workbench **Settings → Models**.
