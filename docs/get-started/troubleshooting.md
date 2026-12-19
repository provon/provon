---
description: Symptom-by-symptom fixes for sign-in, startup, installer services, hooks, OTLP ingestion, conversation grouping, diagnosis, Findings, repair handoff, and seeds.
updated: 2026-12-19
---

# Troubleshooting

Start at the first failed verification stage. A Guard decision, an ingested trace, a diagnostic Run,
a Finding, and a tracker handoff are separate stages.

## Healthy-state checklist

| Stage             | Healthy signal                                                     |
| ----------------- | ------------------------------------------------------------------ |
| Sign-in           | Succeeds; the selected project exists                              |
| Decision / ingest | Guard returns `allow`/`deny`, or OTLP returns `200`/accepted       |
| Traces            | Recent evidence with a stable conversation id                      |
| Rules             | Enabled Rules publish candidates or stay silent on healthy traffic |
| Handoff           | Tracker items exist and resolve back to the Finding after closure  |

## Sign-in, workspace, and the Workbench

| Symptom                                        | Cause                                           | Fix                                                                                                                              |
| ---------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Cannot sign in or create a workspace (managed) | Wrong deployment URL                            | Confirm you are on the Workbench URL for your deployment                                                                         |
| Same (self-hosted)                             | Server down or origin mismatch                  | Confirm the server runs and the Workbench origin matches `PROVON_WORKBENCH_ORIGINS`                                              |
| Behind a reverse proxy                         | Missing forwarding headers                      | Forward the original `Host` and `X-Forwarded-Proto`                                                                              |
| Discover finds no trace                        | Connect step incomplete or key/project mismatch | Complete **Connect**, run one call/sync, verify the snippet key matches the project                                              |
| Discover fails in local dev                    | CLI/API points at the Workbench port            | `PROVON_API_URL` must use the API port (`3001` by default), not `3000`                                                           |
| Workbench loads but API calls fail             | Origin override or proxy                        | Read `pnpm dev` origins; check `PROVON_API_ORIGIN`; forward host/scheme; confirm project membership                              |
| `provon` not found after install               | PATH not updated                                | Reopen shell or source the installer `env`; from source run `pnpm --filter @provon/cli build` then `node cli/dist/bin.js --help` |

## Server startup and installer management

| Symptom                            | Cause                    | Fix                                                                                                       |
| ---------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `pnpm dev` fails to start          | Node too old             | Node.js **22+**; check `node --version`, `pnpm --version`                                                 |
| Port conflict                      | Another process/instance | Workbench defaults to `3000`; use `pnpm dev -- --port 3100`                                               |
| DuckDB error                       | File lock held           | Stop the other Provon instance; the lock must not be held twice                                           |
| Paths resolve oddly                | Relative storage paths   | Runtime paths resolve from the repository root                                                            |
| No `provon-server stop`            | By design                | Foreground: `Ctrl+C`; daemon: `launchctl unload` (macOS) or `systemctl --user stop provon-server` (Linux) |
| Windows service                    | Installer registers none | Run `env.ps1` then `provon-server.cmd` in a separate PowerShell window                                    |
| Logs/data location                 | —                        | Logs `<data-dir>/logs`; data `<data-dir>`; blobs `<data-dir>/blobs`                                       |
| Linux user service exits at logout | Linger disabled          | `loginctl enable-linger <user>`                                                                           |

## Agent hooks

| Symptom                          | Cause                                                                  | Fix                                                              |
| -------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Installs but never denies        | No enabled Block/Transform rule; all Off/Log; key lacks `guard:invoke` | Enable a rule; use a default-capability key; reinstall           |
| Denies everything                | Broad Block rule, or `--fail-mode closed` during an outage             | Set the rule to Log; check API origin reachability               |
| No `provon.guard.tool_call` span | Hook untrusted or key lacks `guard:invoke`/`telemetry:ingest`          | Trust the hook; check capabilities; re-run install               |
| `403` from decision API          | Key missing capability                                                 | Create a default-capability key and re-run `provon hook install` |
| Agent ignores the hook           | Host needs reload/trust                                                | Restart the agent and approve the new hook command               |

Details: [Agent hooks](../connect/agent-hooks.md).

## OTLP returns `401` or `403`

Verify the header format and credential type:

```bash
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $PROVON_API_KEY"
```

The key must be a **project API key with `telemetry:ingest`**; provider keys and GitHub tokens are
invalid OTLP credentials.

## OTLP succeeds but no trace appears

Check in order:

1. Exporter uses OTLP/HTTP, not OTLP/gRPC.
2. Endpoint is the Provon origin or ends in `/v1/traces`.
3. Exporter flushed before process exit.
4. Trace belongs to the same project as the key.
5. Workbench time range includes the span timestamps.

On async runtimes (e.g. Cloudflare), `200` means durably staged and queued; summaries appear after
the raw write completes and the background worker validates records. If a known trace never appears,
inspect ingest-worker and dead-letter logs for malformed envelopes/rejected records.

## OTLP returns `413`, `422`, `501`, or `503`

| Code  | Meaning                                    | Fix                                                   |
| ----- | ------------------------------------------ | ----------------------------------------------------- |
| `413` | Decoded body over 10 MiB default           | Reduce exporter batch size                            |
| `422` | Unsupported content type/encoding/protobuf | Use supported type/encoding; enable protobuf decoding |
| `501` | Signal not enabled on this runtime         | Enable the signal or stop exporting it                |
| `503` | Staging unavailable / queue saturated      | Exponential backoff; honor `Retry-After`              |

Never retry `401`, `402`, `403`, `413`, `422`, or `501` unchanged. Full contract:
[OTLP/HTTP API](../api/otlp.md).

## Grouping and diagnosis quality

| Symptom                           | Cause                       | Fix                                                                                                                                                                                                |
| --------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Traces lack conversation grouping | No stable conversation key  | Add `gen_ai.conversation.id` consistently; reusing a trace id is not a substitute (one conversation has many traces). `session.id` is retained but is not the primary key                          |
| Aliases not recognized            | Used an unsupported name    | Recognized: `conversation.id`, `conversation_id`, `provon.conversation_id`, `thread.id`, `thread_id`                                                                                               |
| Trace visible but not diagnosable | Missing trajectory evidence | Verify bounded root + ordered children; goal in `gen_ai.input.messages`; answer in `gen_ai.output.messages`; tool ids/args/results/failures/retries; `ERROR` + `error.type`; retained raw evidence |
| Search misses an older trace      | Default range too short     | CLI `list`/`search` default to `1h`: `provon traces list --range 7d`; widen the Workbench range picker                                                                                             |
| Content search limited            | Projected previews only     | Content/input/output search matches retained previews (works with projected-only retention); full raw body unavailable later                                                                       |

Diagnosis checklist: [Trace model](../tracing/trace-model.md#diagnosis-readiness) ·
[Best practices](../tracing/best-practices.md).

## No Findings appear from automatic diagnosis

This can be correct — healthy conversations and weak candidates should not produce them. Verify:

| #   | Check                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | At least one Rule enabled under **Rules → Diagnostics** (`/rules?family=diagnostics`; use **Configure rules** from Findings). Automatic diagnosis is off only when every Rule is disabled. |
| 2   | The relevant Rules are enabled.                                                                                                                                                            |
| 3   | Conversation inactive for at least **10 minutes**.                                                                                                                                         |
| 4   | Stable conversation id and usable trajectory exist.                                                                                                                                        |
| 5   | Rule keywords match captured text.                                                                                                                                                         |
| 6   | Signal/confidence thresholds aren't filtering candidates.                                                                                                                                  |
| 7   | A review model is set in **Settings → Models** (or the Rule's `reviewModel`).                                                                                                              |

Separate scheduling from detection with the Rule's **Historical scan** dialog (presets: 24 hours, 7,
30, 90 days, all time; default 30 days). Locally run
`provon diagnose <trace-or-transcript-path> --mode rule-signals` — no review model; deterministic
Findings only.

**A Rule Run is skipped** for one of: Rule disabled; all Rules disabled so scheduling is off;
conversation no longer exists; newer activity superseded the queued snapshot; no reconstructable
trajectory; keywords did not match. Skipped Runs publish no Findings.

## Create repair issue fails

Supported trackers: GitHub, GitLab, Linear, Jira.

| Check                   | Detail                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| Connector enabled       | Enable the tracker on the **Findings** page                                                        |
| Credentials stored      | Token or OAuth connection present                                                                  |
| Default destination set | GitHub/GitLab: owner + repository/project path; Jira: project; Linear: team + project              |
| Token permissions       | Can create issues in that destination                                                              |
| Integration secret      | Deployment has an integration secret for encrypted connector credentials                           |
| OAuth config            | GitHub/GitLab need matching integration client ID and secret; local testing can use a manual token |

## A Finding is handed off but never resolves

Provon stores a provider reference (e.g. `owner/repo#123` or a Jira/Linear key). Resolution sync
requires: connector still enabled; permission to read the work item and linked PRs/changes;
background repair-status loop running; a merged/completed change associated with the item, or the
item closed/done. Closing the Finding in Workbench is not a substitute for the external outcome; an
external close alone does not prove the task improved.

## Seed data

`pnpm seed:demo` requires empty metadata, metering, and telemetry databases and will not merge into
an existing workspace. Stop the server first so DuckDB is not locked; use a separate configured
database to preserve existing data.

## Still blocked

Capture the failing command or HTTP method/path, response status, error code, request ID, runtime
shape (Node or Cloudflare), project ID, and whether the previous loop stage succeeded. Do **not**
include API keys, provider credentials, GitHub tokens, prompts, or private payloads in a public
issue.
