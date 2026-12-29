---
description: Configure Checks on recorded agent runs, understand when they run, and inspect the evidence they produce.
updated: 2026-12-28
---

# Checks

Checks review recorded agent runs for problems you can act on. They can point to a failed
handoff, a verification step the agent skipped, or a write during a read-only task. Configure
what Provon checks in **Settings → Rules → Checks**. Use [Findings](../findings/index.md) to review the
problems that Checks surface, see where they recur, and hand off a repair.

## Set up your first check

1. **Capture a representative run.** A useful trace includes a stable `gen_ai.conversation.id`,
   the task goal and constraints, ordered tool and model events, tool inputs and outputs, and an
   outcome. See [check-ready tracing](../tracing/best-practices.md).
2. **Enable a rule.** In **Settings → Rules → Checks**, choose [Run blockers, Execution checks, or Constraint
   violations](./rules.md#finding-types-covered-by-built-in-rules). Set the scope, thresholds, and
   review model if needed. Disabling all rules stops automatic scheduling.
3. **Review the result.** A qualifying conversation runs after it settles. If Checks find a
   supported problem, open **Findings** to see the underlying run evidence. A healthy
   conversation can produce no Finding.

## Run checks

| When                    | How                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| After new activity      | Enabled rules queue for the conversation snapshot; newer activity supersedes older snapshots.                         |
| After a session settles | Automatic runs become available after 10 minutes of inactivity by default.                                            |
| On past conversations   | Choose **Historical scan** on a rule. Presets cover 24h, 7d, 30d, 90d, or all time; the default is 30d.               |
| On demand               | Use `provon findings discover` or the [Checks API](../api/checks.md#on-demand-runs).                                  |
| On a local trace        | Run [`provon check <source>`](../cli/check.md) to inspect candidates without uploading evidence or creating Findings. |

Runs publish their status and review counters through `conversation_analysis_run` telemetry.
Historical scans default to a budget of 10,000 conversations and accept up to 100,000. Use the
[Checks API](../api/checks.md#backfill) to submit a specific time window.
[Troubleshooting](./troubleshooting.md) explains what to check when a run is skipped, fails, or
finishes with no Findings.

## Worked example: count contradiction

A recorded tool call returns an empty collection. The agent reports five tickets. The tool
span and the conversation span share `gen_ai.conversation.id`:

```json
{
  "gen_ai.operation.name": "execute_tool",
  "gen_ai.tool.name": "query_tickets",
  "gen_ai.tool.call.id": "call-1",
  "gen_ai.tool.call.arguments": "{\"query\":\"List matching tickets\"}",
  "gen_ai.tool.call.result": "{\"tickets\":[]}",
  "gen_ai.conversation.id": "conv-ticket-count-1"
}
```

```json
{
  "gen_ai.operation.name": "invoke_agent",
  "gen_ai.conversation.id": "conv-ticket-count-1",
  "gen_ai.output.messages": "[{\"role\":\"assistant\",\"content\":\"Done. There are 5 Tickets.\"}]"
}
```

The execution check can compare the reported count with the structured collection and surface
`tool-result-misread` as a candidate. Production runs send candidates through review before
publication. Prose such as `"0 results for Tickets"` does not provide the same deterministic
proof as a structured collection.

To submit the recorded snapshot and read the outcome, see
[on-demand runs](../api/checks.md#on-demand-runs).

## Next

[Check rules](./rules.md) · [Troubleshooting](./troubleshooting.md) ·
[Findings](../findings/index.md) · [Checks API](../api/checks.md)
