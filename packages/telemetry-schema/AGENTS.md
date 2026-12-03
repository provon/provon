# telemetry-schema

Runtime-agnostic telemetry schema package for Provon.

- Owns: OpenTelemetry-derived projection types, GenAI semantic-convention projections, Zod validators, and small pure helpers that extract typed semantics from telemetry attributes.
- Defines the shape consumed by OTLP ingest, telemetry persistence, query services, workspaces, tests, and seed data.
- The exported schemas are the single application-level telemetry schema; storage packages and UI packages consume these schemas instead of redefining telemetry shapes.
- Normalizes telemetry into Provon's application projection, not a full 1:1 OTLP wire-format mirror.

## Runtime Boundary

- MUST remain safe to import from Node.js, Cloudflare Workers, browser-adjacent code, and tests.
- MUST NOT import Node-only APIs, Cloudflare-only APIs, database drivers, server frameworks, Svelte/SvelteKit code, or deployment app entrypoints.
- Keep this package side-effect free. It should expose schemas, types, constants, and deterministic pure functions only.
- Do not put OTLP transport decoding, HTTP handlers, persistence logic, migrations, workspace view-models, or runtime adapter wiring here.

## Change Guidance

- Prefer updating the schema here when a telemetry field is meaningful across ingest, storage, and UI consumers.
- Keep package dependencies minimal; `zod` is the validation boundary.
- When changing exported telemetry shapes, update downstream callers directly instead of adding compatibility shims.
- Add focused tests for schema parsing and semantic extraction when changing telemetry normalization behavior.
