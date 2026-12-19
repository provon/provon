---
description: Upgrade self-hosted Provon deliberately — compatibility policy, pre-upgrade backup, Node/Docker and Cloudflare rollout steps, rollback limits, version-specific notes, and usage-aggregate rebuild.
updated: 2026-12-19
---

# Upgrading self-hosted Provon

Upgrade deliberately with a verified backup and a quick rollback path. This page states the
compatibility policy and common sequence; [Operations](./operations.md) covers backup mechanics
and runtime-specific monitoring.

## Compatibility policy

The project is under active development. Refactors update all consumers directly, keep no
compatibility shims, and maintain **only the current initialization baseline** (the Drizzle
migration starts at `0000`). Historical data migration is not part of the development release
workflow. Preserve a recovery copy before any production schema change: application rollback
does not restore data automatically.

```mermaid
flowchart LR
  Notes["Release + upgrade notes"] --> Backup["Coordinated backup"]
  Backup --> Verify["Verify restore"]
  Verify --> Upgrade["Deploy target version"]
  Upgrade --> Checks["Migration + verification"]
  Checks -->|"pass"| Done["Accept release"]
  Checks -->|"fail"| Rollback["Restore data + previous app"]
```

## Before every upgrade

<Steps>
  <Step title="Read the release notes">
    Check the [GitHub Release notes](https://github.com/provon/provon/releases) for the target version.
  </Step>
  <Step title="Check version-specific notes">
    Read `docs/upgrades/v<version>.md` for the target release when present; these files are linked
    from Release notes.
  </Step>
  <Step title="Back up the recovery set">
    Metadata, usage aggregates, raw telemetry/usage facts, blobs, and `PROVON_AUTH_SECRET`.
    The jobs DB holds only in-flight work; Gateway reservations are reconstructed on restart.
  </Step>
  <Step title="Verify the backup">
    Restore it in an isolated environment before touching production.
  </Step>
  <Step title="Record the baseline">
    Note the current application version and configuration revision.
  </Step>
</Steps>

## Node / Docker upgrade

1. Stop new traffic at the reverse proxy; let in-flight requests and background work finish.
2. Send `SIGTERM` and wait for graceful shutdown.
3. Back up the persistent data directory.
4. Start **one** new container or process with the target image/version against the same data.
5. Wait for startup migrations to complete.
6. Verify: `GET /healthz`, sign-in, API-key creation, OTLP ingest, Guard decision and trace
   visibility, a diagnostic Rule run, and Connector actions if enabled.
7. Resume traffic only after all checks pass.
8. Retain the previous image until the release is accepted.

Do not run old and new Node processes concurrently against one local data directory.

## Cloudflare upgrade

1. Read release notes and any version-specific upgrade note.
2. Run `pnpm test:cf`.
3. Export D1 metadata and metering databases.
4. Apply any required Basin Catalog maintenance change.
5. Run `pnpm release:build && pnpm release:check && pnpm release:publish`.
6. Verify each deployment and the complete asynchronous evidence path.
7. Watch queue lag, D1 errors, warehouse writes, and Basin SQL reads through the rollout window.

Publishing does not initialize D1. Apply the current baseline with
`pnpm release:db-init --remote` when the schema must be applied to remote databases.

## Rollback

Application rollback changes code only; it does not restore the current initialization baseline
or reverse persistent-store changes. This development workflow provides no historical migration
or cross-version compatibility guarantee. To recover a live environment:

1. Stop the new process or Worker deployment.
2. Restore the data directory or D1 export from the pre-upgrade backup.
3. Start the previous application version against the restored data.
4. Verify end to end before resuming traffic.

## Version-specific upgrade notes

Releases needing steps beyond this guide carry notes in `docs/upgrades/v<version>.md`, linked
from the GitHub Release notes when they exist.

### Tiered usage-fact storage

Current builds split metering into three layers: per-record raw `usage_facts` in the
telemetry warehouse (DuckDB on Node; Warehouse Container/Iceberg on Cloudflare); additive
`usage_fact_daily`/`usage_fact_period` accumulators; and a `usage_fact_receipts` table in the
metering database. There is no historical backfill; the metering baseline is recreated fresh.

Receipts share raw fact identities and retain pending delivery payloads until the warehouse
acknowledges them. New incremental facts older than 90 days are rejected; expired delivered
receipts can be pruned while pending receipts remain recoverable. Retries must preserve original
occurrence times. Historical corrections use the aggregate rebuild procedure after pending
warehouse deliveries complete.

When deploying this change to an environment already running the pipeline:

1. Drain the ingest and gateway-telemetry queues so no writer straddles the cutover.
2. Flush pending usage out of the commercial wallet durable object before new code starts
   writing markers (private SaaS only; OSS deployments skip this step).
3. Bind the telemetry warehouse executor (`PROVON_TELEMETRY_WAREHOUSE_EXECUTOR`) on every worker
   that records usage (API, telemetry pipeline, diagnostics, maintenance, and the gateway
   durable object on SaaS). The raw append fails closed when the binding is absent.
4. Apply the fresh metering baseline and the warehouse `usage_facts` table together with the new
   code. After cutover, aggregates are rebuilt on demand from the raw table rather than from any
   pre-cutover row log.

To repair divergence after a partial failure, trigger an on-demand rebuild for one organization
and billing period:

- **Cloudflare:** `POST /admin/usage-aggregates/rebuild` on the maintenance worker with
  `Authorization: Bearer <PROVON_AUTH_SECRET>` and
  `{ "organizationId", "startDay", "endDay", "periodStart" }`.
- **Node:** `provon-rebuild-usage --organization-id <id> --start-day YYYY-MM-DD --end-day YYYY-MM-DD [--period-start <epoch-ms>]`
  (the same `usageAggregateRebuilder` is exposed on the server runtime). The anchor defaults to
  the UTC natural month of `start-day`; pass `--period-start` for a different billing period.

## Release independence

Public Node releases and the Cloudflare demo deployment use isolated resource coordinates and
are published independently. Never point one deployment at the other's database, queue, or
bucket resources, and do not reuse generated IDs across environments.
