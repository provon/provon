# meta-store

Drizzle-backed implementations of bounded product persistence ports owned by Provon's domain packages.

- Targets libSQL/SQLite (Node) and D1 (Cloudflare Workers) via Drizzle's libsql/d1 dialects.
- Owns: metadata-database Drizzle schema, generated migrations, drizzle-kit config, and
  bounded product persistence for Findings, Finding work items, Knowledge, Datasets, and
  Dataset Examples.
- Findings retain only their current diagnosis and latest evidence. Analysis execution history
  belongs in Trace telemetry and MUST NOT be duplicated here.
- Receives a driver-native Drizzle handle: Node constructs it from the official `@libsql/client` `Client`, while Cloudflare Workers construct it from `D1Database`. Atomic raw-SQL commands use the narrow `SqlExecutor` capability in `src/sql/`.
- MUST NOT import Node-only or CF-Workers-only APIs directly. Runtime entrypoints own concrete clients and adapters.

Do not add backward compatibility shims; this is a new boundary.

- `src/connectors/` owns vendor-neutral project connection records and persistence interfaces. Vendor support and configuration defaults belong to the API, not the database.
