---
description: Query, search, summarize, and export Provon traces, spans, conversations, and observed users with provon traces.
updated: 2026-12-19
---

# Traces

`provon traces` reads the API-backed trace store: find a trace, inspect its spans, summarize
bottlenecks, or export a bundle for offline diagnosis. Commands need a resolved project and a key
with `telemetry:read`. Local-only analysis uses [`provon diagnose`](./diagnose.md) instead.

```mermaid
flowchart LR
  L["list / search"] --> O["overview"]
  O --> G["get / span"]
  O --> S["summarize"]
  G --> E["export bundle"]
  E --> D["provon diagnose"]
  C["conversations / users"] --> G
```

## Find a trace

```bash
provon traces list --range 6h --limit 20
provon traces search "permission denied" --search-type content --level error --range 24h
provon traces search "$TRACE_ID" --search-type trace-id --range 7d
```

`list` and `search` share the filtering options:

| Flag                    | Default                                             | Meaning                                                      |
| ----------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| `--range <range>`       | `1h`                                                | Relative (`1h`, `24h`, `7d`, …) or explicit range            |
| `--limit <n>`           | `20`                                                | Maximum traces                                               |
| `--cursor <cursor>`     | —                                                   | Cursor from the previous `pagination.nextCursor`             |
| `--query <text>`        | —                                                   | Search text (`list` only; `search` takes a positional query) |
| `--search-type <types>` | search: `trace-id,span-name,operation-name,content` | Comma-separated fields                                       |
| `--level <levels>`      | —                                                   | Comma-separated `ok`, `error`, `unknown`                     |

Available search fields include `trace-id`, `span-id`, `user-id`, `conversation-id`, `span-name`,
`operation-name`, `content`, `input`, and `output`; the server validates the vocabulary.

## Inspect spans

```bash
provon traces overview <trace-id> --limit 100
provon traces get <trace-id>
provon traces span <trace-id> <span-id>
```

| Command                     | What it returns                                                                   | Key flags                             |
| --------------------------- | --------------------------------------------------------------------------------- | ------------------------------------- |
| `overview <trace-id>`       | Trace summary plus paged span summaries                                           | `--limit` (default `100`), `--cursor` |
| `get <trace-id>`            | Every normalized span; the CLI follows span cursors automatically in pages of 500 | —                                     |
| `span <trace-id> <span-id>` | One raw span                                                                      | —                                     |

For large traces start with `overview`; use `get` when full payloads are required. Continue the
overview with the returned `nextSpanCursor`.

## Summarize

```bash
provon traces summarize <trace-id> --top 5
```

Returns a compact `summary` (status, duration, span/error counts, cost, provider/model/user),
`coverage` (fetched vs total spans, truncation), `bottlenecks` (slowest spans), `errors`, token
totals, and dimension lists. Flags: `--limit` span summaries to fetch (default `200`), `--top`
slowest/error spans to include (default `5`). Summarize does not run diagnostic Rules or create
Findings.

## Export a bundle

```bash
provon traces export <trace-id> --out ./trace-evidence
```

| Flag                       | Default            | Meaning                        |
| -------------------------- | ------------------ | ------------------------------ |
| `--out <dir>`              | `<trace-id>-trace` | Output directory               |
| `--force`                  | off                | Overwrite existing files       |
| `--overview-page-size <n>` | `500`              | Span-summary page size         |
| `--no-git-context`         | off                | Skip local Git context capture |

The bundle contains `manifest.json`, `trace.jsonl`, `spans.jsonl`, `overview.json`, and
`git_context.json`. Git context records root, HEAD, branch, remote, and dirty paths — never file
contents. Existing files fail without `--force` (`wx` create mode). Feed the bundle to local
diagnosis:

```bash
provon diagnose ./trace-evidence
```

## Aggregates, conversations, users

```bash
provon traces stats --range 24h --level error
provon traces conversations --search "payment" --user-id <user-id>
provon traces conversation-traces <conversation-id>
provon traces users --range 24h
```

Defaults: `stats`/`conversations`/`users` use `--range 1h`; `conversations` and `users` page at
`--limit 20`, `conversation-traces` at `50`; all support `--cursor`, and `conversations`/`users`
support `--search` (`conversations` also `--user-id`), while `stats` supports `--query` and
`--search-type`.

## Troubleshooting

| Symptom                        | Cause                              | Fix                                           |
| ------------------------------ | ---------------------------------- | --------------------------------------------- |
| `403` on every command         | Key lacks `telemetry:read`         | Recreate the key with the capability          |
| Empty page for a known trace   | Range too narrow or wrong project  | Widen `--range`; run `provon project current` |
| Cursor error after `overview`  | Stale cursor                       | Restart without `--cursor`                    |
| `export` fails on existing dir | Files already present              | Add `--force` or choose a new `--out`         |
| Self-hosted traces missing     | Origin still points at managed API | `provon config set api-url <server-origin>`   |

The Workbench equivalent is [Trace exploration](../tracing/explore.md).

## Next

<CardGrid columns="3">
  <Card title="Diagnose locally" icon="stethoscope" href="./diagnose.md" desc="Run diagnostic rules over an exported bundle."/>
  <Card title="Findings" icon="radar" href="./findings.md" desc="Review clustered failures from settled traces."/>
  <Card title="Explore traces" icon="book-open" href="../tracing/explore.md" desc="The interactive Sessions view."/>
</CardGrid>
