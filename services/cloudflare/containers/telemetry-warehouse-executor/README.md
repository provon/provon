# Telemetry Warehouse Executor

This Cloudflare Container is the internal executor for Provon telemetry tables in
Basin Catalog. The Cloudflare Container application is named
`provon-demo-telemetry-warehouse-executor` for the public Demo. SaaS uses the
original `provon-telemetry-warehouse-executor`; each repository owns its own deployment.

Runtime shape:

1. Worker runtimes call the `PROVON_TELEMETRY_WAREHOUSE_EXECUTOR` Service Binding.
2. `provon-demo-telemetry-warehouse` hashes each organization namespace onto one of 64 stable
   `warehouse-v1-*` executor shards. Append and retention mutations use the same routing function.
3. The Rust binary uses iceberg-rust and the Basin Catalog REST catalog.
4. Telemetry tables are physically isolated by organization id namespace.

The executor pool is bounded independently from tenant count. A shard starts only when addressed and
goes to sleep after inactivity. Each process bounds its in-memory per-table runtime cache with
`PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES`; an idle least-recently-used table runtime is evicted
before a new entry is admitted. Changing the shard count or routing version is a coordinated
migration because append and retention for one organization must never use different routing epochs
concurrently.

The table names inside each organization id namespace are stable:

```text
spans
logs
metrics
trace_summaries
```

## Append idempotency

Append callers provide stable source segments as an `idempotencyKey`,
`firstRecordIndex`, and `recordCount`. The executor stores these ranges in the
target table snapshot property `provon.append-source-ranges.v1`. The property
and the corresponding data files are committed by the same Iceberg
`fast_append`, so a visible marker always describes visible target-table data.
`jobId` is diagnostic only and is not part of source identity.

On the first append after a container start, the executor walks the target
table's current snapshot ancestry and rebuilds merged source coverage. Later
appends use an in-memory per-table cache and update it incrementally after a
successful commit. An uncertain catalog or network failure invalidates both the
table and coverage caches, forcing the retry to recover committed truth from
the catalog. Source ranges are subtracted from existing coverage, so changing a
flush boundary does not cause already committed rows to be appended again.

This guarantee requires source-bearing writes and retained snapshot ancestry.
Callers that omit `sources` are intentionally treated as non-idempotent. Any
snapshot-expiration policy must retain append snapshots for at least the
maximum producer/queue replay horizon.
The repository maintenance script enforces a minimum 15-day Snapshot lifetime
to cover Cloudflare Queue's maximum 14-day replay window. Corrupt source-range
markers fail closed and stop appends until repaired.

Build and pin the image independently from application publishing:

```bash
pnpm release:container:check
pnpm release:container:build --push
pnpm release:container:pin IMAGE_WITH_REAL_SHA256
pnpm release:secrets --only telemetry-warehouse --file secrets.telemetry-warehouse.json
pnpm release:build
pnpm release:check
pnpm release:publish
```

The producer requires a Docker-compatible daemon. Ordinary publish uploads fixed
Worker/Pages artifacts and references the pinned registry image; it does not build
an image, create resources, or initialize databases. Use this repository's
`scripts/release/README.md` for deployment coordinates and resource preparation.

The container binds to `0.0.0.0` in production and requires
`PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN` before it starts. Unauthenticated
mode is only allowed when the Rust executor is bound to a loopback host such as
`127.0.0.1` or `localhost` for local development and tests.

Note: the Rust executor is intentionally the only production path.
