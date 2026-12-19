---
description: Operate Provon as an evidence system — health signals, pipeline monitoring, coordinated backups and restore, Node and Cloudflare upgrades, capacity, retention, and incident runbooks.
updated: 2026-12-19
---

# Self-hosting operations

Operate Provon as an evidence system, not only an HTTP service. Liveness, ingest acceptance,
telemetry visibility, diagnostic execution, and external repair status are separate signals.

## Service objectives

Set explicit targets, then derive alerts and capacity from them rather than from default polling
intervals:

| Signal               | Objective to define                                      |
| -------------------- | -------------------------------------------------------- |
| Workbench and API    | Availability and interactive latency                     |
| OTLP acceptance      | Accepted requests, rejected bodies, admission saturation |
| Evidence visibility  | Time from acceptance to queryable trace                  |
| Diagnostic execution | Time from quiet conversation to completed Run            |
| Queue and jobs       | Oldest pending age, retries, dead letters                |
| Repair status        | Time from external PR/Issue change to Finding update     |
| Retention            | Time from expiry to physical deletion                    |

## Health checks and synthetic verification

Public request-facing deployments expose `GET /healthz` with `status`, `version`, and
`deploymentTarget`:

```bash
curl --fail --silent https://provon.example.com/healthz
```

Use it for the Node process and the API/OTLP Workers. Pipeline, diagnostics, and maintenance
Workers return plain `healthz: ok`; the warehouse Worker exposes `GET /health`.

`/healthz` does not prove metadata queries, telemetry read/write, queue draining, provider
reachability, diagnostics completion, or Connector actions. Add synthetic checks with a
dedicated project:

<Steps>
  <Step title="Authenticated API">
    Query an authenticated API endpoint.
  </Step>
  <Step title="Unique trace">
    Send a small OTLP trace with a unique trace ID.
  </Step>
  <Step title="Visibility gate">
    Poll until the trace is queryable within the visibility objective.
  </Step>
  <Step title="Guard correlation">
    Send a Guard decision and correlate its `evaluationId` to the guard trace.
  </Step>
  <Step title="Diagnostics">
    Periodically run a deterministic diagnostic Rule over known evidence.
  </Step>
</Steps>

Keep synthetic data labeled and outside production diagnostic inputs where possible.

## Monitor the pipeline

### Node

Capture stdout/stderr and alert on repeated error labels:

`[ingest-worker]` · `[gateway-telemetry-worker]` · `[telemetry-summary-materialization]` ·
`[diagnostics]` · `[finding-work-item-sync]` · `[data-retention]` ·
`[meta-store-maintenance]` · `[gateway-usage-reconciliation]`

Also watch process restarts, filesystem free space, file descriptors, memory, CPU, and DuckDB
query latency.

### Cloudflare

Monitor each deployment independently: API/OTLP/pipeline/diagnostics/maintenance errors; queue
backlog, oldest message age, retry exhaustion, and the ingest DLQ; maintenance cron success;
Container starts/failures/write latency; Basin SQL errors; Basin Catalog append, compaction,
snapshot-expiration, and retention failures; and D1/R2/KV/DO/Queue/Container usage.

> [!WARNING]
> A healthy API Worker can coexist with a stalled background Worker. Alert on the oldest
> unfinished work, not only on request error rates.

## Back up the recovery set

One coordinated recovery point contains:

```mermaid
flowchart LR
  Secret["PROVON_AUTH_SECRET<br/>+ storage credentials"] --> Set["Recovery set"]
  Meta["Metadata DB / D1"] --> Set
  Usage["Usage aggregates DB / D1"] --> Set
  Raw["Telemetry + raw usage facts<br/>DuckDB / Basin Iceberg"] --> Set
  Blobs["Blobs + staged payloads<br/>dir / R2"] --> Set
  State["Queues + runtime state"] --> Set
  Config["Config + app version"] --> Set
  Set --> Store["Separate encrypted storage"]
```

1. Metadata. 2. Usage aggregates. 3. Raw telemetry/usage facts. 4. Blobs and staged payloads.
2. Persistent queue/runtime state. 6. `PROVON_AUTH_SECRET` and storage credentials.
3. Deployment configuration and application version.

Store the secret copy separately from encrypted metadata and test restoration on a schedule.

### Node backup

Use a quiesced backup for SQLite and DuckDB:

<Steps>
  <Step title="Drain">
    Stop new API/OTLP traffic at the ingress; let in-flight work finish.
  </Step>
  <Step title="Stop">
    Send `SIGTERM` and wait for graceful shutdown.
  </Step>
  <Step title="Snapshot">
    Copy the complete persistent data directory.
  </Step>
  <Step title="Record">
    Note the Provon version and configuration revision.
  </Step>
  <Step title="Verify">
    Restart and run the standard verification checks.
  </Step>
</Steps>

Include the files behind `PROVON_META_DB_URL`, `PROVON_METERING_DB_URL`,
`PROVON_GATEWAY_DB_URL`, and `PROVON_TELEMETRY_DB_URL`; the jobs DB when queued work must
survive (it holds only in-flight jobs — losing it drops queued work and nothing else);
`PROVON_BLOBS_DIR` and its parent runtime-state directory. Use the libSQL provider's consistent
export for remote stores. Never copy a live DuckDB file from storage with uncertain snapshot
semantics.

### Cloudflare backup

- Export D1 metadata and usage facts before upgrades; test D1 point-in-time recovery.
- Retain Wrangler configs, Durable Object migration history, and resource IDs.
- Protect R2 blobs and the Basin Catalog bucket with account-level access and lifecycle policy.
- Preserve Basin Catalog maintenance settings; record Queue/DLQ expectations.
- Keep deployment and secret inventory outside the Cloudflare account for account-recovery events.

Pre-upgrade D1 exports (use your rendered config filenames):

```bash
pnpm exec wrangler d1 export provon-demo-meta \
  --remote \
  --output provon-demo-meta-pre-upgrade.sql \
  --config services/cloudflare/wrangler.api.toml

pnpm exec wrangler d1 export provon-demo-metering \
  --remote \
  --output provon-demo-metering-pre-upgrade.sql \
  --config services/cloudflare/wrangler.maintenance.toml
```

> [!WARNING]
> Basin Catalog tables are transactionally managed Iceberg data. Do not manually delete or
> rewrite catalog objects as a backup or cleanup method; it can leave table metadata
> inconsistent.

## Restore

Restore into an isolated origin first:

1. Restore metadata with the original `PROVON_AUTH_SECRET`.
2. Restore usage facts to the matching recovery point.
3. Restore telemetry and blobs to the same point.
4. Restore Node runtime state or recreate Cloudflare bindings and queues.
5. Start the same application version that created the backup.
6. Verify sign-in, membership, API keys, stored credentials, traces, Findings, and Connector decryption.
7. Upgrade only after the recovered version is healthy.
8. Switch traffic after end-to-end synthetic checks pass.

Metadata-only restore leaves trace/attachment references missing; telemetry-only restore loses
tenant ownership. Document which degraded restore modes are acceptable.

## Upgrade and rollout

The full compatibility policy and version notes live in [Upgrading](./upgrading.md). The
operational sequence is:

```mermaid
flowchart LR
  Read["Read release notes"] --> Backup["Coordinated backup + verify"]
  Backup --> Drain["Drain traffic / queues"]
  Drain --> Deploy["Deploy one new version"]
  Deploy --> Migrate["Migrations / db-init"]
  Migrate --> Verify["Health + end-to-end checks"]
  Verify -->|"fail"| Rollback["Restore backup + previous version"]
  Verify -->|"pass"| Traffic["Resume traffic, retain old artifact"]
```

- **Node:** quiesce, `SIGTERM`, back up, start one new process against the same data directory,
  wait for startup migrations, verify. Never run old and new processes concurrently on one data
  directory.
- **Cloudflare:** `pnpm test:cf`, export D1s, apply required Basin maintenance,
  `pnpm release:build && pnpm release:check && pnpm release:publish`, then verify every
  deployment and the async evidence path. Publishing does not initialize D1; run
  `pnpm release:db-init --remote` for the current baseline. Application rollback does not restore
  D1, R2, Queue, or Durable Object state.

## Capacity and scaling

**Node** — scale vertically and control evidence volume: CPU/memory for request handling and
DuckDB queries; disk capacity and IOPS; body/batch limits; capture and retention; loop batch
sizes. More default replicas create independent local queues. Move to shared adapters or
Cloudflare when one process is insufficient.

**Cloudflare** — scale the constrained service: OTLP admission and queue backlog; consumer
concurrency/batch; warehouse Container instances and append coalescing; Basin SQL latency and
summary freshness; D1/DO hot keys; Catalog small-file count and compaction. Raising admission
without consumer/warehouse capacity only moves the bottleneck into queue age.

## Retention operations

Verify three mechanisms independently:

| Mechanism                   | Scope                                         |
| --------------------------- | --------------------------------------------- |
| Project telemetry retention | Expired telemetry rows and files              |
| Raw payload retention       | Prompt, response, and raw OTLP representation |
| Platform lifecycle          | Staged objects, Iceberg snapshots, compaction |

Retention is not backup expiration: recovery copies need a separate policy and documented
destruction time. Cloudflare retention runs in the Maintenance cron (`0 */6 * * *`, every six
hours); Node uses `PROVON_DATA_RETENTION_INTERVAL_MS` (default six hours).

After changing maintenance settings, run the dry run:

```bash
pnpm configure:cf:telemetry-maintenance
```

Defaults: staging objects expire after 7 days; snapshots keep at least a 15-day window (queue
replay idempotency) and the last 10; compaction targets 64 MB. Do not shorten the snapshot
window independently.

## Incident runbooks

### Model provider incident

Preserve the failing Run id and provider error; check credentials and route in
**Settings → Models**; inspect attempts, guardrail events, and usage reservations; keep evidence.

### Ingest backlog

Separate acceptance errors from post-acceptance lag; measure oldest pending work and dependency
errors; stop raising admission limits; restore the writer/store/consumer; verify replay and
deduplication before clearing dead letters.

### Credential exposure

Revoke the exposed credential at its authority; disable the affected integration/project path;
search logs and trace evidence for captured secrets; replace and verify. Treat
`PROVON_AUTH_SECRET` exposure as deployment-wide encrypted-credential exposure requiring a full
reauthorization/re-encryption event.

### Storage recovery

Stop writes; preserve the failed state; restore into isolation; validate tenant ownership and
cross-store references; resume only after end-to-end checks.

## Release gate

- Recovery set and restore procedure are current and tested.
- Health, queue, background-job, storage, and provider alerts are active.
- Synthetic API, Guard, and OTLP checks pass.
- New version and configuration revision are recorded.
- Current initialization baseline is prepared explicitly before the first release.
- Evidence visibility and diagnostic latency stay within objectives.
- Retention and Basin Catalog maintenance completed successfully.
- Previous artifact and rollback procedure remain available.
