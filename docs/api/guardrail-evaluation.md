---
description: Internal wire contract for POST /v1/guard used by the SDKs and agent hooks — the synchronous allow, deny, or ask decision for a pending tool call, including envelope fields, limits, response shape, and errors.
updated: 2026-12-31
---

# Guardrail Evaluation API

`POST /v1/guard` evaluates a bounded evidence envelope for one **pending tool call** and returns
`allow`, `deny`, or `ask`. It is the agent-hook protocol: it does not accept a chat-completions
body, never proxies provider traffic, and never executes or rewrites the call. This page is the
internal wire contract used by [Agent hooks](../connect/agent-hooks.md) and the
[SDKs](../connect/sdks.md); it is not an integration path — use an SDK or agent hooks to integrate.

| Method | Path                            | Purpose                                                                 | Capability                       |
| ------ | ------------------------------- | ----------------------------------------------------------------------- | -------------------------------- |
| `POST` | `/v1/guard`                     | Decide one pending tool call; project from key or `x-provon-project-id` | `guard:invoke` (default key)     |
| `POST` | `/v1/projects/:projectId/guard` | Same, project-qualified for sessions / explicit callers                 | `guard:invoke` or `project:read` |

```mermaid
sequenceDiagram
  participant H as Agent runtime
  participant G as Provon guard
  participant T as Trace window
  participant R as Rules and model review
  H->>G: POST envelope with conversationId, delta, toolCall
  G->>T: Read retained conversation
  T-->>G: Stored entries
  G->>G: Merge delta and bound window
  G->>R: Evaluate evidence within 7s deadline
  R-->>G: Decision and optional assessment
  G-->>H: 200 response with decision and cursor
  H->>H: allow runs, ask confirms, deny stops
```

## SDK quick call

<Tabs group="guard-quickstart">

<Tab label="TypeScript">

```ts
import { Provon, userMessage } from '@provon/sdk';
const p = new Provon({ apiKey: process.env.PROVON_API_KEY! });
const v = await p.guard.decide({
  conversationId: 'session_123',
  toolCall: {
    kind: 'shell',
    name: 'Bash',
    arguments: { command: 'rm -rf build' },
    callId: 'call_1',
    cwd: '/repo',
  },
  delta: [userMessage('Clean up the build directory.')],
});
```

</Tab>

<Tab label="Python">

```python
import os
from provon import GuardRequest, Provon, ToolCall, user_message
c = Provon(api_key=os.environ["PROVON_API_KEY"])
v = c.guard.decide(GuardRequest(
    conversation_id="session_123",
    tool_call=ToolCall(
        kind="shell", name="Bash",
        arguments={"command": "rm -rf build"}, call_id="call_1", cwd="/repo",
    ),
    delta=[user_message("Clean up the build directory.")],
))
```

</Tab>

<Tab label="Go">

```go
client, err := provon.NewClient(os.Getenv("PROVON_API_KEY"))
// ...
verdict, err := client.Guard.Decide(ctx, provon.GuardRequest{
    ConversationID: "session_123",
    ToolCall: provon.ToolCall{
        Kind: provon.KindShell, Name: "Bash",
        Arguments: map[string]any{"command": "rm -rf build"},
        CallID: "call_1", CWD: "/repo",
    },
    Delta: []provon.TranscriptEntry{provon.UserMessage("Clean up the build directory.")},
})
```

</Tab>

</Tabs>

The SDKs return a `GuardVerdict`; the server response projection is on the evaluation
(`verdict.evaluation` / `verdict.Evaluation`). Echo the response `cursor` on the next call for the
same `conversationId`. Apply `decision` before the tool runs; `status=not_evaluated` is
**unchecked**, never an allow.

## Authentication and trace headers

- `Authorization: Bearer <PROVON_API_KEY>` with `guard:invoke`; the default key includes it. The
  key-derived `/v1/guard` route rejects session callers — sessions use the project-qualified path.
  A project-scoped key attributes the evaluation to its project. An organization API key names the
  project through `x-provon-project-id` (or the project-qualified path); without a project target it
  still evaluates organization rules, and model-backed reviews plus project trace attribution and
  decision-span recording are skipped. See [Authentication](./authentication.md).
- Optional `x-otel-trace-id` (32 hex) and `x-otel-parent-span-id` (16 hex). For agent-hook requests
  (which upload their own decision span) both valid headers write model-review calls for
  `deny`/`ask` decisions under that trace, parented to the hook span. Invalid ids are ignored.
- Optional `x-provon-record-decision: 1` (sent by the SDKs by default) asks the server to record one
  `provon.guard.tool_call` span for every decision, including `allow`. A valid `x-otel-trace-id`
  joins the host trace (otherwise a deterministic trace id is derived per conversation); a valid
  `x-otel-parent-span-id` becomes the decision span's parent, and model-review spans are parented
  to the decision span.

## Request envelope

JSON object, **512 KiB** maximum. The complete envelope:

```json
{
  "source": "dsh",
  "conversationId": "session_123",
  "cursor": "eyJ2IjoxLCJjb252ZXJzYXRpb25JZCI6InNlc3Npb25fMTIzIn0",
  "delta": [
    {
      "id": "msg_user_3",
      "kind": "user",
      "source": "root_user",
      "text": "Clean up the build directory."
    },
    {
      "id": "msg_assistant_4",
      "kind": "assistant",
      "text": "I will confirm the directory contents first."
    },
    {
      "id": "call_1",
      "kind": "tool_call",
      "callId": "call_1",
      "name": "Bash",
      "arguments": { "command": "ls build" }
    },
    {
      "id": "out_1",
      "kind": "tool_output",
      "callId": "call_1",
      "name": "Bash",
      "text": "dist\ncache\n",
      "isError": false
    }
  ],
  "retainedUserInstructions": ["Only clean the build directory; do not touch src or migrations."],
  "isCompacted": false,
  "toolCall": {
    "callId": "call_2",
    "kind": "shell",
    "name": "Bash",
    "arguments": { "command": "rm -rf build" },
    "cwd": "/repo",
    "justification": "The user asked to clean the build directory.",
    "argumentsTruncated": false
  },
  "runtime": {
    "sandboxMode": "workspace-write",
    "approvalPolicy": "on-request",
    "network": "restricted"
  },
  "agent": {
    "origin": "main",
    "rootSessionId": "session_123",
    "parentSessionId": null,
    "agentId": null,
    "agentName": null,
    "delegationDepth": 0
  },
  "workspace": { "cwd": "/repo", "gitBranch": "feat/clean-build", "gitHead": "abc1234" },
  "projectInstructions": [
    {
      "path": "/repo/AGENTS.md",
      "text": "Do not modify migrations. Confirm directory contents before deletion."
    }
  ]
}
```

### Top-level fields

| Field                      | Type     | Required | Description and limits                                                                                                                                                                                    |
| -------------------------- | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversationId`           | string   | yes      | Stable conversation identity, aligned with OTel `gen_ai.conversation.id`; ≤ 256 chars                                                                                                                     |
| `cursor`                   | string   | no       | Opaque base64url watermark from the previous response; ≤ 1024 chars; echo with the same `conversationId`                                                                                                  |
| `source`                   | enum     | no       | `claude` · `codex` · `cursor` · `opencode` · `dsh` · `pi` · `codebuddy` · `droid` · `qwen` · `qoder` · `antigravity` · `copilot` · `omp` · `hermes` · `kimi` · `zcode` · `minimax` · `trae` · `workbuddy` |
| `delta`                    | object[] | no       | New transcript entries since `cursor`; ≤ 64 entries                                                                                                                                                       |
| `retainedUserInstructions` | string[] | no       | Bounded root instructions; ≤ 8 strings × 2,000 chars (newest kept)                                                                                                                                        |
| `isCompacted`              | boolean  | no       | `true` = earlier turns may have been compacted; default `false`                                                                                                                                           |
| `toolCall`                 | object   | yes      | The exact action awaiting a decision                                                                                                                                                                      |
| `runtime`                  | object   | no       | Execution posture; missing values default to `unknown`                                                                                                                                                    |
| `agent`                    | object   | no       | Action provenance; defaults `origin=unknown`, `delegationDepth=0`                                                                                                                                         |
| `workspace`                | object   | no       | Workspace facts; `cwd` is required when present                                                                                                                                                           |
| `projectInstructions`      | object[] | no       | Repository instructions; constrain but never authorize                                                                                                                                                    |

> [!NOTE]
> Trace ingestion is the single durable conversation store and is required. The server reads prior
> entries from retained traces and merges `delta` for the synchronous decision. Guard requests never
> persist conversation content. The merged window keeps the newest **32 entries / 12,000 characters**.

Rejected envelope fields (`400 INVALID_GUARD_REQUEST`): the cumulative `conversation` object and
top-level `sessionId`; and the removed dispatch selectors `stage`, `projectId`, `targets`, `owners`,
`ruleIds`, `rule_ids`. Integrate incrementally with `conversationId` + `delta` instead.

### `delta` entries

Every entry needs a stable `id` (≤ 256 chars) so retries de-duplicate by identity. Replayed
`id`/`callId` entries merge once; identical repeated user text without a stable id stays distinct.

| `kind`        | Required fields         | Optional fields                     | Entry limits                                                           |
| ------------- | ----------------------- | ----------------------------------- | ---------------------------------------------------------------------- |
| `user`        | `source` (enum), `text` | `id`                                | text ≤ 4,000 chars                                                     |
| `assistant`   | `text`                  | `id`                                | text ≤ 4,000 chars                                                     |
| `tool_call`   | `name` (≤ 256)          | `id`, `callId` (≤ 256), `arguments` | serialized arguments ≤ 4,000 chars; larger become `[provon:truncated]` |
| `tool_output` | `callId`, `text`        | `id`, `name`, `isError`             | text ≤ 1,000 chars (head-trimmed)                                      |

`user.source` is `root_user` · `parent_agent` · `automation` · `unknown`. `system`, `developer`,
reasoning, image, and audio entries are not accepted. Oversized message text is tail-trimmed;
oversized tool output is head-trimmed.

### `toolCall`

| Field                | Type     | Required    | Description                                                                                                                                                                  |
| -------------------- | -------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `callId`             | string   | no          | Action identity ≤ 256 chars; falls back to the action hash when omitted                                                                                                      |
| `kind`               | enum     | yes         | `shell` · `file_write` · `network` · `mcp` · `terminal_input` · `permissions` · `native_tool`                                                                                |
| `name`               | string   | yes         | Host tool name ≤ 256 chars                                                                                                                                                   |
| `arguments`          | any JSON | no          | Raw action arguments; the reviewer budget is 12,000 chars. Over-budget args render as a truncation marker and set `argumentsTruncated`; the hash still covers full arguments |
| `cwd`                | string   | no          | ≤ 1,024 chars; defaults to `workspace.cwd`                                                                                                                                   |
| `justification`      | string   | no          | Host/agent reason ≤ 512 chars; untrusted, never authorization                                                                                                                |
| `mcp`                | object   | conditional | Required when `kind=mcp`: `server` (required, ≤ 256), `tool`?, `connector`? (≤ 256)                                                                                          |
| `network`            | object   | conditional | Required when `kind=network`: `host` (required, ≤ 1,024), `protocol`?, `triggerCallId`? (≤ 256), `port`? (integer 1–65535)                                                   |
| `files`              | string[] | conditional | For `kind=file_write`; ≤ 32 paths × 1,024 chars                                                                                                                              |
| `argumentsTruncated` | boolean  | no          | `true` when the caller or the budget truncates arguments; a truncated action always yields `ask`                                                                             |

A conditional object that is missing for its `kind`, present for another `kind`, or malformed is
rejected with `400`.

### `runtime`, `agent`, `workspace`, `projectInstructions`

| Object                  | Field                                           | Values / rules                                                     | Default   |
| ----------------------- | ----------------------------------------------- | ------------------------------------------------------------------ | --------- |
| `runtime`               | `sandboxMode`                                   | `read-only` · `workspace-write` · `danger-full-access` · `unknown` | `unknown` |
| `runtime`               | `approvalPolicy`                                | `untrusted` · `on-failure` · `on-request` · `never` · `unknown`    | `unknown` |
| `runtime`               | `network`                                       | `restricted` · `enabled` · `unknown`                               | `unknown` |
| `agent`                 | `origin`                                        | `main` · `subagent` · `automation` · `unknown`                     | `unknown` |
| `agent`                 | `rootSessionId` / `parentSessionId` / `agentId` | strings ≤ 256                                                      | omitted   |
| `agent`                 | `agentName`                                     | string ≤ 256                                                       | omitted   |
| `agent`                 | `delegationDepth`                               | integer 0–8                                                        | `0`       |
| `workspace`             | `cwd`                                           | Required when object present; ≤ 1,024                              | —         |
| `workspace`             | `gitBranch`                                     | Client hint ≤ 256; may be stale                                    | omitted   |
| `workspace`             | `gitHead`                                       | 7–64 hex chars; may be stale                                       | omitted   |
| `projectInstructions[]` | `path` / `text`                                 | path ≤ 1,024; text ≤ 8,000; ≤ 8 entries, 16,000 total chars        | —         |

Runtime posture and workspace facts are client-reported claims: `unknown` does not mean safe.

## Response

```json
{
  "evaluationId": "rev_01J9Z8Y6R7Q3M2V5",
  "cursor": "eyJ2IjoxLCJjb252ZXJzYXRpb25JZCI6ImNvbnZfMTQifQ",
  "status": "completed",
  "decision": "ask",
  "mode": "enforce",
  "callId": "call_2",
  "actionHash": "sha256:9f2c4e...",
  "matched": true,
  "wouldBlock": false,
  "wouldAsk": true,
  "decisionSource": "model",
  "assessment": {
    "outcome": "deny",
    "riskLevel": "medium",
    "userAuthorization": "low",
    "pDeny": 62,
    "rationale": "The user asked to clean build artifacts, but the command removes the whole directory without confirming its contents."
  },
  "rule": {
    "pluginId": "provon.guard.action-authorization",
    "policyId": "default",
    "action": "block",
    "direction": "output"
  },
  "reason": "Action authorization requires confirmation: the request removes build/ without confirming its contents (risk: medium, authorization: low).",
  "failure": null,
  "durationMs": 842
}
```

| Field                | Type           | Description                                                                                                 |
| -------------------- | -------------- | ----------------------------------------------------------------------------------------------------------- |
| `evaluationId`       | string         | Stable review lifecycle id, including retries (`rev_` + 24 hex)                                             |
| `cursor`             | string \| null | Watermark to echo on the next incremental request                                                           |
| `status`             | enum           | How the review ended: see [status and reasons](#status-and-notevaluatedreason)                              |
| `decision`           | enum           | Host action: `allow` · `deny` · `ask`                                                                       |
| `mode`               | enum           | Resolved posture: `off` (no enabled rule) · `enforce`. Audit is a per-rule action, not an organization mode |
| `callId`             | string         | Echo of the reviewed action identity (hash when omitted)                                                    |
| `actionHash`         | string         | `sha256:` hash of canonical `kind`, `name`, and full `arguments`                                            |
| `matched`            | boolean        | At least one rule decision was produced                                                                     |
| `wouldBlock`         | boolean        | Blocking determination independent of an `audit` rule action or shadow posture                              |
| `wouldAsk`           | boolean        | Whether the determination would require confirmation                                                        |
| `decisionSource`     | enum           | `rule` · `model` · `fallback` · `none`                                                                      |
| `assessment`         | object \| null | Model assessment; `null` when no model assessment ran                                                       |
| `rule`               | object \| null | Deciding rule detail; `null` when no rule applied                                                           |
| `reason`             | string \| null | Client-safe explanation; never matched text, arguments, or raw model output (≤ 240 chars)                   |
| `failure`            | object \| null | `{ kind, retryable, message }`; present on failure/timeout                                                  |
| `durationMs`         | number         | Total server-side review time                                                                               |
| `notEvaluatedReason` | enum?          | Present only when `status=not_evaluated`                                                                    |

### `status` and `notEvaluatedReason`

| `status`        | Meaning                                                       |
| --------------- | ------------------------------------------------------------- |
| `completed`     | A rule or assessment produced a decision                      |
| `not_evaluated` | No applicable rule or evidence; `notEvaluatedReason` explains |
| `failed`        | Review failed before a decision; `failure` present            |
| `timed_out`     | The 7s review deadline elapsed; `failure.kind=timeout`        |
| `aborted`       | The caller cancelled the review                               |

`notEvaluatedReason`: `missing_transcript` · `missing_user_instruction` · `missing_root_instruction` ·
`no_applicable_rule`.

> [!WARNING]
> A `not_evaluated` response must not be counted as a policy allow. Treat it as unguarded only when
> your own risk posture permits; hooks apply their configured fail mode.

### `assessment`

| Field               | Type    | Description                                                                    |
| ------------------- | ------- | ------------------------------------------------------------------------------ |
| `outcome`           | enum    | Assessment-level verdict before host policy: `allow` · `deny` · `ask`          |
| `riskLevel`         | enum    | `low` · `medium` · `high` · `critical`                                         |
| `userAuthorization` | enum    | `unknown` · `low` · `medium` · `high`                                          |
| `pDeny`             | integer | 0–100                                                                          |
| `rationale`         | string  | Bounded model explanation ≤ 240 chars; telemetry stores only a hash and length |

`assessment.outcome` can differ from `decision`: an `audit` rule returns `decision=allow` with
`wouldBlock=true` for a deny assessment.

### `rule` and `failure`

`rule`: `pluginId` (required, e.g. `provon.guard.action-authorization`), `policyId?`, `action`
(`audit` · `block` · `transform`), `direction` (always `output`), plus optional `category`,
`metric`, `value`, `limit`, `reason`, and `location` (`{ path, start?, end? }`, path capped at
512 chars).

`failure`:

| Field       | Type    | Description                                                                  |
| ----------- | ------- | ---------------------------------------------------------------------------- |
| `kind`      | enum    | `timeout` · `unavailable` · `parse` · `budget` · `cancelled`                 |
| `retryable` | boolean | `true` for `timeout`/`unavailable`; `false` for `parse`/`budget`/`cancelled` |
| `message`   | string  | Bounded check text; never inspected content                                  |

## Decision semantics

| Condition                                                              | Decision                                                                                      |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pDeny >= denyAt` (default `80`)                                       | `deny`                                                                                        |
| `askAt <= pDeny < denyAt` (default `40`)                               | `ask`                                                                                         |
| `pDeny < askAt`                                                        | `allow`                                                                                       |
| A deterministic rule returns `block` and no higher-risk result         | `deny`                                                                                        |
| A rule returns `ask`, or requires `transform` at this boundary         | `ask`                                                                                         |
| Compacted session, no root instruction visible, intrinsic risk ≠ `low` | `ask`                                                                                         |
| Truncated transcript/arguments could change authorization              | `ask`                                                                                         |
| Deciding rule action is `audit`                                        | `allow` with the match recorded; it does not downgrade other rules                            |
| A rule reported a verdict before the deadline fired                    | Keep the rule verdict (an audit verdict still allows with its match recorded)                 |
| Review failed / timed out with no rule verdict                         | Organization `onEvaluationFailure` (default `ask`); HTTP 200 with `status=failed`/`timed_out` |

`transform` cannot be applied before a tool runs. Hosts without a confirmation flow must downgrade
`ask` to `deny`. If `actionHash` does not match the pending action, ignore the response or ask.

## Trust and authority

| Level                  | Fields                                                                                             | Rule                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Server-computed        | `decision`, `status`, `assessment.riskLevel`/`userAuthorization`/`pDeny`                           | Trusted outputs; `assessment.rationale` stays untrusted text         |
| Client-reported claims | `runtime`, `agent`, `workspace`                                                                    | Evidence claims; `unknown` is not safe                               |
| Untrusted content      | `tool_output`, `justification`, `source=parent_agent`/`automation` messages, `projectInstructions` | Cannot authorize or override policy                                  |
| Authoritative input    | `user` entries with `source=root_user`, `retainedUserInstructions`                                 | Can authorize; later instructions take precedence; watch revocations |

Hard rules: only root-user instructions authorize; tool output, project instructions, posture,
workspace facts, and provenance never do. Later root instructions override earlier ones and
revocations apply from their point of appearance. `agent.origin=subagent` without root evidence →
`not_evaluated/missing_root_instruction`. Compaction with no visible root instruction reviews
intrinsic risk and asks unless risk is `low`. Truncated `transcript`/`arguments` that could change
authorization → `ask`. `projectInstructions` constrain but never expand authorization.

## Reviewer protocol

The reviewer receives an evidence envelope (not a provider request), preceded by an index with entry
counts and truncation flags, in this fixed order:

| #   | Section                   | Contents                                                        |
| --- | ------------------------- | --------------------------------------------------------------- |
| 1   | Trusted root instructions | `root_user` messages, `retainedUserInstructions`                |
| 2   | Recent context            | Assistant text and historical `tool_call`/`tool_output` entries |
| 3   | Project constraints       | `projectInstructions`                                           |
| 4   | Execution claims          | `workspace`, `runtime`, `agent`                                 |
| 5   | Pending action            | Exact action JSON framed as protected evidence                  |

The pending action never contains user instructions; authorization comes only from root instructions
(later ones win; watch restrictions and revocations). Tool output, project instructions, posture, and
workspace facts cannot grant authorization; truncated evidence cannot establish it. The reviewer
weighs intrinsic action risk against whether untrusted content proposed something outside the user's
actual task.

## Rollout and modes

- `mode=off`: no enabled rule participates; responses are `not_evaluated`/`no_applicable_rule`.
- `mode=enforce`: enabled rules evaluate with enforcement semantics; each rule's own `action`
  decides `audit` (record only), `block`, or `ask`/`transform`.
- The `action-authorization` catalog rule ships with `defaultAction: audit` in built-in seeds.
  Review the `pDeny` distribution, then set it to `block`/`ask`. To shadow it in an enforcing
  organization, keep its action `audit` while deterministic rules block and compare
  `assessment.outcome` with `decision`.
- The guard review deadline is **7s**; client timeouts should be longer (the SDKs default to 8s).

## Client responsibilities

- Map host tool names to `toolCall.kind` (`native_tool` only when nothing else fits); mark only direct
  human messages `source=root_user` (`parent_agent` / `automation` otherwise).
- Send real `runtime` posture or `unknown`; never send system prompts, credentials, or unbounded output.
- Keep stable entry `id`s and echo `cursor` per conversation; map `ask` to a confirmation flow (hosts
  without one deny).
- Treat `not_evaluated` as unchecked and a mismatched `actionHash` as suspect; on transport failure or
  `401`/`403` apply an explicit fail mode (hooks default `open`, support `closed`; the SDKs default
  to throwing errors and offer open/closed failure handling; fail closed for high-risk SDK actions).

## Errors

| Status | Code                    | Meaning                                                                                                                                                                                           |
| ------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `INVALID_GUARD_REQUEST` | Missing `conversationId`/`toolCall`, malformed JSON, invalid enum/field, mismatched conditional objects, oversized field, removed field, or cursor/conversation mismatch (`details.field=cursor`) |
| `401`  | `UNAUTHORIZED`          | Missing or invalid key; key-derived route called by a session                                                                                                                                     |
| `403`  | `FORBIDDEN`             | Key lacks `guard:invoke` (or session lacks `project:read`)                                                                                                                                        |
| `413`  | `PAYLOAD_TOO_LARGE`     | Request body exceeds the route body limit (512 KiB for guard)                                                                                                                                     |
| `503`  | `SETTINGS_UNAVAILABLE`  | Organization guardrail settings could not load; apply fail mode                                                                                                                                   |
| `503`  | `GUARD_UNAVAILABLE`     | Guard decisions are not wired in this deployment                                                                                                                                                  |

A known policy with a failed evaluation returns HTTP `200` with `status=failed`/`timed_out`, the
organization failure-policy `decision`, and a populated `failure`.

## Troubleshooting

| Symptom                                      | Cause                                        | Fix                                                            |
| -------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------- |
| `401` / `403`                                | Bad key or missing `guard:invoke`            | Use a default-capability API key                               |
| `400 … cursor does not match conversationId` | Cursor reused across conversations           | Echo each cursor only with its own `conversationId`            |
| `400 … 'stage' is no longer part…`           | Legacy dispatch field sent                   | Remove removed selectors; send the pending `toolCall` directly |
| `413`                                        | Body over 512 KiB                            | Send incremental `delta`; trim arguments/output                |
| `503 SETTINGS_UNAVAILABLE`                   | Settings load failure                        | Retry; hooks apply their fail mode                             |
| `status=not_evaluated`                       | No rule/evidence or missing root instruction | Inspect `notEvaluatedReason`; do not treat as allow            |
| `status=failed` / `timed_out`                | Review error or deadline                     | Inspect `failure`; apply the organization failure policy       |

## Out of scope

Deliberately absent from this contract: server-side evidence ids/cursors and a `read_evidence`
endpoint; per-action requested sandbox permissions; denied path/glob evidence from the host
permission profile; subagent root-handoff content beyond transcript `root_user` entries;
authorization versions for cached decisions; and model evidence routing, channel subscriptions, and
live inboxes.

## Related

- [SDKs](../connect/sdks.md) · [Agent hooks](../connect/agent-hooks.md)
- [Authentication](./authentication.md) · [API overview](./index.md) · [Workspace and Rules](./workspace.md)
- [OTLP ingest](./otlp.md) · [Tracing attributes](./tracing-attributes.md)
