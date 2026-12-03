# Ingest CLI

`provon ingest` gets agent sessions into Provon as OTLP traces. It covers two complementary
paths:

- **Live capture** (`provon setup ingest`) — install asynchronous trace hooks into AI coding tools.
  Synchronous tool-call blocking is a separate command, [`provon setup guard`](./install-hooks.md).
- **Backfill sync** (`provon ingest sync`) — scan persisted transcript directories and upload
  them as traces.

```mermaid
flowchart LR
  subgraph Live[Live capture]
    H[Trace hook event] --> D[Detached reporter]
  end
  subgraph Backfill[Backfill sync]
    S[Transcript directory scan] --> R[OTLP projection]
  end
  D --> OTLP[OTLP /v1/traces]
  R --> OTLP
  OTLP --> WS[Workbench Traces]
```

## Prerequisites

- A selected project id and reporting credential (see [Authentication](./authentication.md)).
- For live hooks: the target coding tool installed so detection passes (use `--all` or an explicit
  `--agent <id>` with `provon setup ingest` to force installation anyway).
- For sync: a directory containing supported transcript files.

## Quick Start

```bash
# Live: install trace hooks for all detected tools
provon --project <project-id> --api-key <key> setup ingest

# Live: install synchronous tool-call guard hooks
provon --project <project-id> --api-key <key> setup guard

# Backfill: one pass over an existing transcript directory
provon ingest sync ~/.claude/projects --once
```

## Commands

| Command                     | Description                                                         |
| --------------------------- | ------------------------------------------------------------------- |
| `provon setup ingest`       | Install or remove trace hooks (see [Setup CLI](./install-hooks.md)) |
| `provon ingest sync <path>` | Backfill one transcript directory, or watch it continuously         |
| `provon ingest trace`       | Internal trace runtime entry; not for manual use                    |

## Live Capture vs Backfill Sync

|            | Live capture (`hooks`)                   | Backfill sync (`sync`)                |
| ---------- | ---------------------------------------- | ------------------------------------- |
| Trigger    | Agent trace hook events (stop, idle)     | Directory scan or watcher             |
| Latency    | Detached after the hook fires            | Batch, on-demand                      |
| Best for   | Ongoing sessions                         | Existing local transcripts            |
| State      | Hook entries in tool config files        | Local state store with content hashes |
| Idempotent | Yes; re-running updates existing entries | Yes; unchanged files are skipped      |

Sync state is stored under `~/.local/state/provon/sync/` (override with `XDG_STATE_HOME` or
`PROVON_SYNC_STATE_DIR`), keyed by transcript path, API URL, and project id.

## Supported Transcript Formats

`sync` parses Claude Code JSONL (`~/.claude/projects`), Codex session JSONL
(`~/.codex/sessions`), and Pi session files (`~/.pi/agent/sessions`). Pass any directory path
explicitly; the parser detects the format from file content. Live hooks cover the wired coding
tools listed in [Agent Hooks](./install-hooks.md).

## Success Check

- Live: after installing, run one agent turn and open the project's **Traces** view; a new
  conversation should appear within the hook's reporting delay.
- Sync: `provon ingest sync <path> --once` returns `ok: true` with scanned/processed counts;
  repeat it and confirm processed counts drop to zero (state-aware skip).

## Troubleshooting

| Symptom                                    | Likely cause                                                   | Fix                                                                     |
| ------------------------------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `MISSING_PROJECT_ID` on hooks install      | No project in profile or flags                                 | `provon project use <id>`, or pass `--project <id>`                     |
| Guard hook not installed                   | Guard install is a separate command                            | Run `provon setup guard`                                                |
| Hooks install succeeds but nothing reports | Plugin target currently inactive in this build (see page note) | Use sync backfill for that tool, or check `PROVON_TRACE_DEBUG=1` output |
| `sync` uploads nothing every run           | State file key mismatch after changing project/API URL         | State keys on path + API URL + project; rerun against the same target   |
| Upload payload rejected                    | Tool output too large                                          | Lower `--include-tool-output` or `--max-payload-bytes`                  |
| Watch mode exits immediately               | `SIGINT`/`SIGTERM` received                                    | Re-run without `--once` in a persistent terminal                        |

## Sub-pages

- [Setup CLI](./install-hooks.md) — full reference for `provon setup`
- [Sync CLI](./sync.md) — full reference for `provon ingest sync`
