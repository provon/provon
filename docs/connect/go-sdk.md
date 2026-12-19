---
description: Install and use the provon Go SDK to evaluate tool calls before execution, enforce allow/deny/ask decisions, and handle context deadlines and *provon.Error codes.
updated: 2026-12-19
---

# Go SDK

`github.com/provon/provon/sdk/go` is the official dependency-free Go client (Go 1.22+, standard library only), with `EvaluateToolCall` for friendly input and `Evaluate` for the raw envelope.

```mermaid
flowchart LR
  A["EvaluateToolCallInput"] --> T["EvaluateToolCall()"]
  R["EvaluationRequest"] --> E["Evaluate()"]
  T --> P["POST /v1/guard"]
  E --> P --> O["*EvaluateResult"]
```

## Install and initialize

```bash
go get github.com/provon/provon/sdk/go@latest
```

```go
import provon "github.com/provon/provon/sdk/go"

client, err := provon.NewClient(os.Getenv("PROVON_API_KEY")) // safe for concurrent use
if err != nil { log.Fatal(err) }
```

One client per project key. The key needs `guard:invoke` (default key includes it). Base URL defaults to `https://api.provon.dev`, timeout to 8s; options override:

```go
client, err := provon.NewClient(
    os.Getenv("PROVON_API_KEY"),
    provon.WithBaseURL("http://127.0.0.1:3000"),
    provon.WithTimeout(8*time.Second),
)
```

## Evaluate a tool call

`EvaluateToolCall` maps the friendly input to the canonical camelCase envelope and returns a typed result.

```go
result, err := client.EvaluateToolCall(ctx, provon.EvaluateToolCallInput{
    ConversationID: "session_123",
    Name:           "Bash",
    Kind:           provon.KindShell, // defaults to provon.KindNativeTool
    Arguments:      map[string]any{"command": "rm -rf build"},
    CallID:         "call_2", CWD: "/repo",
    Justification:  "The user asked to clean the build directory.",
    Delta: []provon.ConversationMessage{
        {Role: provon.RoleUser, Content: "Clean up the build directory."},
        {Role: provon.RoleAssistant, Content: "I will confirm the contents first."},
    },
})
if err != nil { return err } // see errors below

switch {
case result.Denied():
    return fmt.Errorf("tool blocked: %s", result.Reason)
case result.RequiresConfirmation():
    if err := askUserForConfirmation(result.Reason); err != nil { return err } // no host → deny
}
// result.Allowed() — execute the tool.
```

Full evidence set:

```go
result, err := client.EvaluateToolCall(ctx, provon.EvaluateToolCallInput{
    ConversationID: "session_123", Name: "send_email", Kind: provon.KindNetwork,
    Arguments: map[string]any{"to": "team@example.com", "subject": "Deploy notes"},
    Source:    provon.SourceCodex, // claude | codex | cursor | opencode | dsh | pi
    CWD:       "/repo",
    Delta:     []provon.ConversationMessage{{Role: provon.RoleUser, Content: "Send the deploy notes to the team."}},
    Runtime:   &provon.RuntimePosture{SandboxMode: provon.SandboxWorkspaceWrite, Network: provon.NetworkRestricted},
    Agent:     &provon.AgentInfo{Origin: provon.OriginMain, DelegationDepth: 0},
    Workspace: &provon.WorkspaceInfo{CWD: "/repo", GitBranch: "feat/release"},
    ProjectInstructions: []provon.ProjectInstructionInput{{Path: "AGENTS.md", Text: "Do not email secrets."}},
})
```

## Delta mapping and kinds

`Delta []provon.ConversationMessage` accepts only the two friendly roles for entries new since the last `Cursor`:

| Friendly               | Wire entry                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `provon.RoleUser`      | `{kind: "user", source: "root_user", text: ...}` — authoritative root-user evidence |
| `provon.RoleAssistant` | `{kind: "assistant", text: ...}`                                                    |

Keep `ConversationID` stable and pass the previous `Cursor`; the server merges delta with the durable trace window (ingestion required). Kinds: `KindShell`, `KindFileWrite`, `KindNetwork`, `KindMCP`, `KindTerminalInput`, `KindPermissions`, `KindNativeTool` (default). `tool_call`/`tool_output` history, non-root sources (`parent_agent`, `automation`), or compaction flags use raw `Evaluate`. `provon.BuildEvaluationRequest(input)` performs the same mapping as a pure exported function for tests/payload inspection.

## Result fields

`EvaluateToolCall`/`Evaluate` return `*EvaluateResult`. In `audit` mode the server returns `decision: "allow"` while `WouldBlock`/`WouldAsk` report enforcement; `NotEvaluatedReason` is not an allow.

| Field                     | Meaning                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| `Decision`                | `allow`, `deny`, or `ask` (`provon.Decision`).                                              |
| `Reason`                  | Client-safe explanation.                                                                    |
| `DecisionSource`          | `rule`, `model`, `fallback`, or `none`.                                                     |
| `ReviewID`                | Stable review identity for retries/support.                                                 |
| `Status`                  | `completed`, `not_evaluated`, `failed`, `timed_out`, or `aborted`.                          |
| `DurationMS`              | Server review time in ms.                                                                   |
| `Mode`                    | `off`, `audit`, or `enforce`.                                                               |
| `WouldBlock` / `WouldAsk` | Enforcement-equivalent results; meaningful in `audit`.                                      |
| `Assessment`              | `*Assessment`: `Outcome`, `RiskLevel`, `UserAuthorization`, `PDeny`, `Rationale`, or `nil`. |
| `Rule`                    | `*Rule` (`PluginID`, `Action`, `Location`, ...) or `nil`.                                   |
| `Failure`                 | `*EvaluationFailure` (`Kind`, `Retryable`, `Message`) or `nil`.                             |
| `NotEvaluatedReason`      | Present when `Status` is `not_evaluated`.                                                   |
| `Raw`                     | Original JSON object (`map[string]any`, numbers as `json.Number`).                          |

Convenience methods: `Allowed()`, `Denied()`, `RequiresConfirmation()`.

## Raw envelope

Send an already-built payload unchanged with `Evaluate` (the exact `POST /v1/guard` contract; [limits](../api/guardrail-evaluation.md)):

```go
result, err := client.Evaluate(ctx, provon.EvaluationRequest{
    Source: provon.SourceDSH, ConversationID: "session_123", Cursor: previousCursor,
    ToolCall: provon.PendingToolCall{Kind: provon.KindShell, Name: "Bash", Arguments: map[string]any{"command": "ls"}},
    Delta:    []provon.TranscriptEntry{{Kind: "user", Source: string(provon.UserSourceRootUser), Text: "List the directory."}},
})
```

## Context, timeouts, and errors

Every call takes a `context.Context`; `WithTimeout` composes with it, so cancellation and deadlines combine. Failures are `*provon.Error` with a stable `Code`:

```go
result, err := client.EvaluateToolCall(ctx, input)
if err != nil {
    var provonErr *provon.Error
    if errors.As(err, &provonErr) {
        fmt.Println(provonErr.Code, provonErr.Status, provonErr.Field, provonErr.Message)
    }
    // errors.Is(err, context.DeadlineExceeded) / context.Canceled also work.
}
```

- SDK codes: `timeout`, `network_error`, `invalid_response`, `invalid_request`, `invalid_configuration`.
- Server codes (with `Status`/`Field`): `INVALID_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, `SETTINGS_UNAVAILABLE`; canonical `{"error":{"code","message","details":{"field"}}}` and flat `{"code","message"}` bodies are both parsed.
- Default timeout 8s; timeout code `timeout` wraps `context.DeadlineExceeded`. `401`/`403` always deny; `status: "failed"` is not an allow.

## Troubleshooting

| Symptom                                     | Cause                                     | Fix                                               |
| ------------------------------------------- | ----------------------------------------- | ------------------------------------------------- |
| Code `timeout` / `context.DeadlineExceeded` | Deadline below review time or slow origin | Raise `WithTimeout`; check `WithBaseURL`.         |
| `network_error`                             | Unreachable origin                        | Verify base URL; use the self-hosted origin.      |
| `FORBIDDEN` / `UNAUTHORIZED`                | Bad key or missing `guard:invoke`         | Default-capability key; always deny.              |
| `invalid_configuration`                     | Empty API key                             | Pass a non-empty key to `NewClient`.              |
| `status: "failed"` / `not_evaluated`        | Server review error                       | Inspect `Failure`; fail closed for risky actions. |

Transport failures need an explicit fail mode; hooks implement `open`/`closed` in [Agent Hooks](./agent-hooks.md).

## Next

<CardGrid columns="3">
  <Card title="Guard API" icon="plug" href="./guard-api.md" desc="The raw HTTP contract and response shape."/>
  <Card title="TypeScript SDK" icon="terminal" href="./typescript-sdk.md" desc="The same workflow in TypeScript."/>
  <Card title="Python SDK" icon="database" href="./python-sdk.md" desc="Synchronous Python client with dataclasses."/>
</CardGrid>
