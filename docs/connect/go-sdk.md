---
description: Install and use the Go SDK — evaluate tool calls, enforce fail modes, manage conversation state with GuardSession, and fetch memory context.
updated: 2026-12-19
---

# Go SDK

`github.com/provon/provon/sdk/go` is the official dependency-free Go client
(Go 1.22+, standard library only). It is the supported programmatic integration
path and covers the full Guard request contract, fail-mode enforcement,
conversation session state, decision evidence, and memory context.

```mermaid
flowchart LR
  A["Tool call + transcript window"] --> S["GuardSession / EvaluateToolCall"]
  S --> E["Provon guard evaluation"]
  E --> R["*EvaluateResult / EnforcementResult"]
  R --> D{"allow / deny / ask"}
```

## Install and initialize

```bash
go get github.com/provon/provon/sdk/go@latest
```

```go
import provon "github.com/provon/provon/sdk/go"

client, err := provon.NewClient(
    os.Getenv("PROVON_API_KEY"),
    provon.WithBaseURL("https://api.provon.dev"), // default; self-hosted origin otherwise
    provon.WithFailMode(provon.FailModeOpen),      // default; or FailModeClosed
    provon.WithRecordDecision(true),               // default: record Trace decision span
    // provon.WithProjectID("proj_123"),            // optional; selects project-qualified memory path
)
if err != nil {
    log.Fatal(err)
}
```

The key needs `guard:invoke` (default key includes it). One client per project
key; a `Client` is safe for concurrent use. Default timeout is 8s.

## Evaluate a tool call

`EvaluateToolCall` maps friendly input to the wire envelope and returns a typed
result. `CallOptions` (variadic) carries trace headers, extra headers and the
ask policy.

```go
result, err := client.EvaluateToolCall(ctx, provon.EvaluateToolCallInput{
    ConversationID: "session_123",
    Name:           "Bash",
    Kind:           provon.KindShell, // defaults to KindNativeTool
    Arguments:      map[string]any{"command": "rm -rf build"},
    CallID:         "call_2",
    CWD:            "/repo",
    Justification:  "The user asked to clean the build directory.",
    Delta: []provon.ConversationMessage{
        {ID: "msg_1", Role: provon.RoleUser, Content: "Clean up the build directory."},
        {ID: "msg_2", Role: provon.RoleAssistant, Content: "I will confirm first."},
    },
})
if err != nil { return err }

switch {
case result.Denied():
    return fmt.Errorf("tool blocked: %s", result.Reason)
case result.RequiresConfirmation():
    if err := askUserForConfirmation(result.Reason); err != nil { return err }
}
if result.Allowed() { /* execute the tool */ }
```

All pending tool-call kinds and conditional fields are typed:

| Kind                                                                     | Required target fields                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `KindShell` / `KindTerminalInput` / `KindPermissions` / `KindNativeTool` | —                                                                                     |
| `KindMCP`                                                                | `MCP: &provon.McpTarget{Server: "github", Tool: "search", Connector: "github"}`       |
| `KindNetwork`                                                            | `Network: &provon.NetworkTarget{Host: "example.com", Protocol: "https", Port: &port}` |
| `KindFileWrite`                                                          | optional `Files: []string{...}`                                                       |

Set `ArgumentsTruncated: true` when arguments were truncated before sending.

## Enforce with fail mode

`EnforceToolCall` / `Enforce` apply the same safety semantics as installed
agent hooks: `FailMode` on transport errors, always deny on `401`/`403`/`413`,
action-hash verification, failed-review handling, `not_evaluated` handling, and
an ask policy (`AskPolicyDeny` default, `AskPolicyReturn` to surface `ask`).
They return an `EnforcementResult` and do not return a Go error for transport
or policy failures.

```go
enforced := client.EnforceToolCall(ctx, provon.EvaluateToolCallInput{
    ConversationID: "session_123",
    Name:           "Bash",
    Kind:           provon.KindShell,
    Arguments:      map[string]any{"command": "rm -rf build"},
    Delta: []provon.ConversationMessage{
        {ID: "msg_1", Role: provon.RoleUser, Content: "Clean up the build directory."},
    },
}, provon.CallOptions{OnAsk: provon.AskPolicyDeny}) // zero value also denies ask

if !enforced.Allowed() {
    return fmt.Errorf("blocked: %s", enforced.Reason)
}
```

`EnforcementResult` carries `Decision`, `Reason`, `Failed`, `Status`, `Result`,
`Error` and `Allowed()`. Key rules:

- Transport/API errors follow `FailMode` (`open` allows with `Failed=true`,
  `closed` denies). `401`/`403`/`413` always deny.
- The echoed `ActionHash` is verified against the action you sent; mismatch
  denies.
- `not_evaluated` is treated through `FailMode`; it is never a completed allow.
- `failed`/`timed_out`/`aborted` honor the server's project failure-policy
  decision while flagging `Failed=true`.
- A rejected cursor is cleared and retried once without it.

## Sessions and conversation state

`GuardSession` owns the state agent hooks otherwise persist in a checkpoint
file: the opaque cursor, delivered entry ids, retained root-user instructions
and sticky compaction flag. Pass the recent transcript window with stable ids;
already-delivered entries are skipped automatically.

```go
session, err := provon.NewGuardSession(client, provon.GuardSessionOptions{
    ConversationID: "session_123",
    Source:         "claude",
    Runtime:        &provon.RuntimePosture{SandboxMode: provon.SandboxWorkspaceWrite, Network: provon.NetworkRestricted},
    Workspace:      &provon.WorkspaceInfo{CWD: "/repo", GitBranch: "main"},
})
if err != nil { return err }

result, err := session.EvaluateToolCall(ctx, provon.GuardSessionInput{
    Name:      "Bash",
    Kind:      provon.KindShell,
    Arguments: map[string]any{"command": "rm -rf build"},
    Delta: []provon.TranscriptEntry{
        {ID: "msg_1", Kind: "user", Source: string(provon.UserSourceRootUser), Text: "Clean up the build directory."},
        {ID: "msg_2", Kind: "assistant", Text: "I will inspect it first."},
    },
})
```

`Delta` entries are wire transcript entries (`user` / `assistant` / `tool_call`
/ `tool_output`). Entries without an `ID` receive a stable generated id that
stays the same when the same failed call is retried.

State persists through a `GuardSessionStore` (default
`NewMemoryGuardSessionStore()`). For process restarts or multi-process runtimes,
implement `Load(conversationID)` / `Save(conversationID, state)` on your storage.

## Per-call options

`CallOptions`:

- `TraceID` / `ParentSpanID`: mapped to `x-otel-trace-id` /
  `x-otel-parent-span-id` so decision and review spans join your host trace;
  without trace headers Provon derives one deterministic trace id per
  conversation.
- `Headers`: extra request headers merged over static `WithHeaders`.
- `OnAsk`: `AskPolicyDeny` (default) or `AskPolicyReturn` for enforce methods.

Per-call deadlines and cancellation use the standard `context.Context`;
`WithTimeout` composes with caller deadlines.

## Memory context

`MemoryContext` fetches the bounded, pre-framed project memory block used by
agent hooks. By default it calls the key-derived `/v1/memories/context` route
(project derived from the API key, like guard and traces); an explicit
`ProjectID` / `WithProjectID` selects the project-qualified twin. Default
timeout is 4s; pass a shorter `Timeout` or context deadline if needed.

```go
baseline, err := client.MemoryContext(ctx, provon.MemoryContextOptions{Layer: "baseline"})
recall, err := client.MemoryContext(ctx, provon.MemoryContextOptions{
    Layer: "recall",
    Query: userPrompt,
})
if err == nil && recall != nil && recall.Context != nil {
    injectAdditionalContext(*recall.Context)
}
```

`recall` defaults to `limit=8`; `baseline` uses the server's session-start
budget unless you pass `Limit`. Memory management/sync still uses the
[Memory API](../api/memories.md).

## Result fields

`EvaluateToolCall` / `Evaluate` return `*EvaluateResult`. In per-rule audit
actions `decision` is `allow` while `WouldBlock`/`WouldAsk` report enforcement;
`Mode` is `off` or `enforce`.

| Field                                 | Meaning                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| `Decision`                            | `allow`, `deny`, or `ask` (`provon.Decision`).                                              |
| `Allowed()`                           | True only when `Status == "completed"` and `Decision == "allow"`.                           |
| `Denied()` / `RequiresConfirmation()` | Convenience decision checks.                                                                |
| `Reason`                              | Client-safe explanation.                                                                    |
| `DecisionSource`                      | `rule`, `model`, `fallback`, or `none`.                                                     |
| `EvaluationID`                        | Stable evaluation identity.                                                                 |
| `Cursor`                              | `*string` watermark to echo as `Cursor`; `nil` when absent.                                 |
| `Status`                              | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                          |
| `DurationMS`                          | Server review time in ms.                                                                   |
| `Mode`                                | `off` or `enforce`.                                                                         |
| `WouldBlock` / `WouldAsk`             | Enforcement-equivalent results.                                                             |
| `Assessment`                          | `*Assessment`: `Outcome`, `RiskLevel`, `UserAuthorization`, `PDeny`, `Rationale`, or `nil`. |
| `Rule`                                | `*Rule` (`PluginID`, `Action`, ...) or `nil`.                                               |
| `Failure`                             | `*EvaluationFailure` (`Kind`, `Retryable`, `Message`) or `nil`.                             |
| `NotEvaluatedReason`                  | Present when `Status == "not_evaluated"`.                                                   |
| `Raw`                                 | Original JSON object (`map[string]any`, numbers as `json.Number`).                          |

> A `not_evaluated` response is **not** a policy allow. `EnforceToolCall`
> applies your fail mode to it.

## Errors

Every failure is a `*provon.Error` with a stable `Code`:

```go
result, err := client.EvaluateToolCall(ctx, input)
if err != nil {
    var provonErr *provon.Error
    if errors.As(err, &provonErr) {
        fmt.Println(provonErr.Code, provonErr.Status, provonErr.Field, provonErr.Message)
    }
    // Apply your fail mode here, or use EnforceToolCall.
}
```

- SDK codes: `timeout`, `network_error`, `invalid_response`, `invalid_request`,
  `invalid_configuration`.
- Server codes (with `Status`/`Field`): `INVALID_REQUEST`, `UNAUTHORIZED`,
  `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, `SETTINGS_UNAVAILABLE`; canonical
  `{"error":{"code","message","details":{"field"}}}` and flat
  `{"code","message"}` bodies are both parsed.
- `errors.Is(err, context.DeadlineExceeded)` and `errors.Is(err, context.Canceled)`
  still work through `Error.Unwrap`.
- A server-side evaluation with `status: "failed"` or `"timed_out"` is returned
  as a result; inspect `Status` and `Failure` (or use `EnforceToolCall`).

## Low-level client

`Evaluate(ctx, envelope)` and `Enforce(ctx, envelope)` send an already-built
`EvaluationRequest` unchanged with optional `CallOptions`. Prefer
`EvaluateToolCall` / `GuardSession` unless you are writing a host adapter.

## Next

<CardGrid columns="2">
  <Card title="TypeScript SDK" icon="terminal" href="./typescript-sdk.md" desc="The same workflow in TypeScript."/>
  <Card title="Python SDK" icon="database" href="./python-sdk.md" desc="The same workflow in Python."/>
</CardGrid>
