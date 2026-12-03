# AGENTS.md

## Service Deployment Roles

- `services/node-server` is the Node.js server entrypoint. It is intended to run inside a Docker-based virtual machine environment, where long-lived server processes, traditional networking, and container-managed runtime dependencies are expected. It owns all Node-only runtime composition (libSQL, DuckDB, local blob storage, migrations, queues, background loops, Hono serving, Workbench handler attachment) directly under `src/`.
- `services/cloudflare` is the edge worker entrypoint. It is intended to run on edge platforms, currently primarily Cloudflare, where the runtime model is event-driven, platform-constrained, and optimized for globally distributed execution.

## Architectural Boundary

These services represent deployment models and should be treated as separate runtime targets. Shared business logic should live in packages outside `services/` when appropriate, while service-specific code should respect the capabilities and constraints of its own deployment environment.
