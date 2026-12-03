# Dashboard Feature

This directory owns the Workspace dashboard UI only.

## Boundary Rules

- Import dashboard definitions, UI metadata, options, time-range helpers, and shared types from the relevant `@provon/observability/dashboards/*` public subpath.
- Do not import telemetry-store query modules from this directory. SQL compilation, query execution, and prior-range query behavior belong behind API/server code.
- Do not import internal `@provon/observability/views/*` modules from this directory; use `@provon/observability/dashboards/*` as the browser-safe public boundary. SQL expressions, table names, time columns, and physical column mappings belong in `@provon/telemetry-store`, not in the Workspace bundle.
- Keep all telemetry query execution behind the browser API client in `packages/app/src/lib/api/`.
- The source-of-truth module boundary is documented in `packages/observability/src/AGENTS.md`.

## Design Intent

- `@provon/observability/dashboards/*` public subpaths are the only cross-package runtime dependencies this UI feature should use for dashboard schema and metadata.
- The UI may render and edit `DashboardDefinition` and `WidgetDefinition`, but it must not compile SQL or know physical telemetry storage details.
- API/server behavior belongs in `@provon/api` and observability query contracts, not in Svelte components or dashboard view helpers.

## Validation

- Run `pnpm --filter @provon/app typecheck` after changes in this directory.
- If shared dashboard contract changes, also run `pnpm --filter @provon/observability typecheck` and rebuild observability before checking app consumers.
