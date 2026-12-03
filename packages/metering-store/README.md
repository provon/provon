# @provon/metering-store

`@provon/metering-store` persists idempotent, aggregated usage facts outside the
metadata database.

The package owns the relational usage schema and ledger implementation. Runtime
entrypoints inject a driver-native Drizzle handle over the shared `MeteringDb`
type:

- Node constructs the libSQL handle from a dedicated SQLite/libSQL client.
- Cloudflare constructs the native D1 handle in the service entrypoint from a dedicated D1 database.

Only the commit write strategy differs: libSQL commits one interactive
transaction, while D1 commits bounded atomic batches. All read and prune
queries are shared between the two ledgers.

Usage meters and fact semantics live next to the ledger; deployment
composition supplies its own recorders and attribution layers.

## Aggregate tables

The schema has three tables:

- `usage_fact_daily` — one additive row per
  organization/project/meter/UTC-day (`units` plus the five token columns).
- `usage_fact_period` — one additive row per organization/project/meter/period
  anchor. OSS anchors at the UTC natural month; commercial deployments anchor at
  the billing cycle. The current-period row is the real-time quota accumulator.
- `usage_fact_receipts` — one receipt per stable fact identity, with an immutable
  occurrence time, a 90-day expiry, and the original payload until warehouse delivery
  is acknowledged. Delivered receipts are pruned after expiry; pending receipts
  survive expiry. Daily and period aggregates are permanent.

`commitUsageFacts` atomically inserts receipts and increments daily/period rows.
Identity is the same organization/meter/source hash used by raw warehouse rows
and warehouse append sources. Reordering, splitting or overlapping transport batches
does not create another fact; the first committed payload remains authoritative.
libSQL commits the full request in one transaction. D1 uses bounded atomic groups;
if a later group fails, retry skips the successful groups and commits the remainder.
`model_tokens` rows always carry
the five non-null token columns whose sum equals `units`, enforced by a SQL
CHECK.

Read methods are `getUsage`/`getModelTokenUsage` (UTC-day window over the daily
table) and `getPeriodUsage` (point read of one period anchor). The raw,
per-record facts live in the telemetry warehouse (DuckDB/Cloudflare), which also
backs on-demand aggregate rebuilds.

## Replay and delivery recovery

New incremental facts must arrive before `occurredAt + 90 days`. A deployment may
shorten admission through `UsageLedgerOptions.replayWindowMs`, but cannot exceed
90 days; receipt retention always uses the full 90 days so later configuration
changes cannot reopen already pruned identities. Existing pending receipts remain
deliverable after their deadline. A missing, expired receipt raises
`UsageReplayExpiredError`; historical corrections require an explicit aggregate rebuild.
Callers must retain the original occurrence or acceptance time across retries.

`WarehouseUsageRecorder` commits the receipt payload and aggregates first, then
appends the persisted payload with the fact identity as its immutable one-record
warehouse source. Only a successful append permits acknowledgment and payload
clearing. Append failures, acknowledgment failures and interrupted commits leave
recoverable receipts. Scheduled recovery reads this backlog without incrementing
aggregates or charging the wallet again. Attempt times rotate failed receipts
behind unattempted facts; organization failures are isolated and reported.
Each runtime recovery tick processes at most 100 facts. Monitor pending receipts
and warehouse failures, and increase recovery capacity for sustained backlogs.
Rebuild only after pending delivery for the covered period has completed.

The initialization schema is the development baseline, not a historical migration.
