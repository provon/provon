# metering-store

Relational persistence for billable Provon usage aggregates.

- Owns the metering database schema, migrations, and `MeteredUsageLedger` implementations.
- Receives a driver-neutral `MeteringDb` Drizzle handle (`src/db/sqlite-database.ts`, structurally identical to meta-store). Node constructs it from the official `@libsql/client` `Client` in `src/db/metering-db.ts`; the Cloudflare entrypoint constructs the native `D1Database` handle in `services/cloudflare/src/platform/d1/metering-db.ts` (the package never imports `drizzle-orm/d1` outside tests). Only the commit write strategy is driver-specific: the libSQL ledger (`src/usage/libsql-metered-usage-ledger.ts`) uses one interactive transaction, the D1 ledger (`src/usage/d1-metered-usage-ledger.ts`) uses bounded atomic `batch()` groups; window/period reads, receipt delivery and prune SQL live once in `src/usage/aggregate-queries.ts` and `src/usage/receipt-queries.ts`. Drizzle tables are split per role under `src/schema/` with an `index.ts` barrel, mirroring meta-store.
- Must not depend on `@provon/meta-store`, runtime SDKs, subscription state, or Stripe.
- Three tables only: additive `usage_fact_daily` (UTC-day) and `usage_fact_period` (period anchor) accumulators, and `usage_fact_receipts`. Receipt identity equals the organization/meter/metered-object hash used by warehouse raw rows and append sources. Receipt insertion and increments are atomic per libSQL transaction or bounded D1 group; retries skip committed identities.
- New facts are admitted within at most 90 days of immutable occurrence time. Receipts retain identities for the full 90 days even when admission is shortened. Prune only expired, acknowledged receipts; pending payloads survive expiry and are cleared only after successful warehouse append. Daily and period rows are permanent.
- Per-record audit facts live in `@provon/telemetry-store`'s warehouse `usage_facts` table. Receipt payloads are a temporary durable delivery backlog, not another permanent audit table. `replaceUsageAggregates` overwrites one period from delivered raw warehouse totals and never writes receipts.

Do not add fallback reads or dual writes to the metadata database.
