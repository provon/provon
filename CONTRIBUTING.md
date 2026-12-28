# Contributing to Provon

Thanks for contributing to Provon.

## Architecture

Provon is organized as a pnpm workspace monorepo with explicit boundaries.

### Runtime entrypoints

- `cli` — command-line product for automation around the Workbench API.
- `desktop` — official macOS desktop client for the Workbench and local agent hooks.
- `services/node-server` — Node.js server entrypoint for the self-hosted Provon runtime.
- `services/cloudflare` — Cloudflare Worker entrypoint for edge runtime.

### Shared packages

- Domain packages such as `@provon/auth`, `@provon/tenancy`, `@provon/observability`, and `@provon/gateway` own their request/response shapes and policies, including their own identifier minting and derivation; there is no common domain kernel.
- `@provon/meta-store` — relational metadata database for users, sessions, API keys, organizations, projects, memberships, provider keys, usage policies, pricing records, integrations, and auth helpers.
- `@provon/telemetry-schema` — OpenTelemetry and GenAI schema/types used by ingest, storage, UI, tests, and seed data.
- `@provon/agent-catalog` — coding-agent catalog (ids, hook targets, source tokens, labels, icons, hook capabilities, headless launch profiles) shared by the CLI, guardrails, Workbench, and desktop.
- `@provon/telemetry-store` — DuckDB telemetry persistence, query services, and retention helpers through an injected query executor.
- `@provon/api` — server-side API: Hono app, auth/session handling, API keys, Gateway, OTLP ingest, model provider routes, management services, and backend adapter wiring.
- `@provon/app` — Workbench UI source. It owns product UI, page data loading, feature view-models, browser-side API clients, and route composition, but no adapter or deployment build.

### Dual database layout

| Database  | Package                   | Role                                                                                                                  | Engines                                |
| --------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Metadata  | `@provon/meta-store`      | Users, sessions, API keys, organizations, projects, memberships, provider keys, usage policies, pricing, integrations | libSQL/SQLite for Node, D1 for Workers |
| Telemetry | `@provon/telemetry-store` | OpenTelemetry spans, logs, metrics, trace summaries, project retention                                                | DuckDB                                 |

## Setup

```bash
pnpm install
```

## Local Development

Configure local development defaults in `.env.local`. Copy `.env.local.example`
if the file does not exist. Telemetry defaults to a local DuckDB file.

The telemetry schema init runner creates the `spans`, `logs`, and `metrics` tables:

```bash
pnpm duckdb:init
```

Start the default local development stack:

```bash
pnpm dev
```

`pnpm dev` is the default self-hosted Provon Node development entrypoint. It is a
repository script, not a `provon` CLI subcommand. The workflow starts a normal
Vite Workbench Host on `127.0.0.1:3000` and an API-only Node runtime on
`127.0.0.1:3001`; Vite proxies API-owned paths so the browser keeps one origin.
It loads `.env.local` from the repository root and normalizes local relative
paths such as `.provon/data/meta.db`, `.provon/data/telemetry.duckdb`, and
`.provon/blobs` before starting package-scoped processes. Production builds inject the
entrypoint-owned `adapter-node` handler into `@provon/node-server`.

If another local server is already running, either stop it or choose isolated
development resources:

```bash
pnpm dev -- --port 3001 --data-dir .provon/isolated
```

`--data-dir` derives the metadata, metering, jobs, telemetry and blob locations from one directory,
so a second stack never shares background queues or billing state with the first. Individual
resources can still be overridden with `--db`, `--metering-db`, `--jobs-db`, `--telemetry-db`, and
`--blob-dir`.

Self-hosted Provon Node stores blob payloads in `PROVON_BLOBS_DIR` by default, which
is the local equivalent of the Worker `PROVON_R2` binding.

### Common development scripts

Repository development uses root scripts, not a `provon` CLI subcommand.

```bash
pnpm dev                    # Node app with API + Workspace on :3000
pnpm dev -- --port 3001     # same stack on another HTTP port
pnpm dev -- --data-dir .provon/isolated   # fully isolated second stack
pnpm dev -- --telemetry-db duckdb:.provon/data/telemetry-alt.duckdb
pnpm dev:once               # build once, then run the Node server
pnpm dev:cf                 # preview the Cloudflare backend Worker stack
pnpm dev:pages              # run the Workbench Pages Host with Vite
pnpm preview:pages          # preview the built Pages deployment against the local API Worker
pnpm dev:worker:api         # preview the management API Worker
pnpm dev:worker:telemetry-pipeline   # preview the telemetry pipeline Worker
pnpm dev:worker:checks # preview the conversation analysis Worker
pnpm dev:worker:maintenance # preview the scheduled maintenance Worker
pnpm dev:worker:otel        # preview the split OTel Worker
pnpm dev:worker:gateway     # preview the split Gateway Worker
pnpm test:cf                # all Cloudflare preflight, runtime, and local integration checks
pnpm test:cf:preflight      # Worker typecheck, dry-runs, size, and package-boundary checks
pnpm test:cf:runtime        # Node and workerd runtime tests with real local bindings
pnpm test:cf:integration    # isolated multi-Worker stack with D1 migration and OTLP queue flow
pnpm test:cf:local          # also dry-run local untracked wrangler.*.toml configs
pnpm lint
pnpm typecheck
pnpm test
```

## Cloudflare Worker Development

Create the Worker configs when developing the Cloudflare entrypoint:

```bash
cp services/cloudflare/wrangler.api.example.toml services/cloudflare/wrangler.api.toml
cp services/cloudflare/wrangler.otel.example.toml services/cloudflare/wrangler.otel.toml
cp services/cloudflare/wrangler.gateway.example.toml services/cloudflare/wrangler.gateway.toml
cp services/cloudflare/wrangler.telemetry-pipeline.example.toml services/cloudflare/wrangler.telemetry-pipeline.toml
cp services/cloudflare/wrangler.checks.example.toml services/cloudflare/wrangler.checks.toml
cp services/cloudflare/wrangler.maintenance.example.toml services/cloudflare/wrangler.maintenance.toml
cp .dev.vars.example .dev.vars
```

`wrangler dev` reads `.dev.vars`; do not commit that file. Worker telemetry uses
`PROVON_TELEMETRY_BACKEND=cloudflare-basin-sql` plus the `PROVON_BASIN_SQL_*`
configuration in the Wrangler configs. `PROVON_TELEMETRY_DB_URL` is for
the Node runtime only.

Generate a development auth secret with:

```bash
openssl rand -base64 32
```

Run the Worker stack locally:

```bash
pnpm dev:cf
```

`pnpm dev:cf` starts the API Worker as the primary local Worker and runs the OTel,
Gateway, telemetry pipeline, conversation analysis, and scheduled maintenance Workers as auxiliary
Workers in the same Wrangler dev session.
Run `pnpm dev:pages` separately for the Workbench. Use the per-Worker scripts
only when you intentionally want to isolate one deployment.

- API: `http://127.0.0.1:8787` from `pnpm dev:cf`
- Workbench: Vite development URL from `pnpm dev:pages`
- The deployed Workbench uses this version's configured Demo API origin.
- Direct OTel or Gateway testing: run `pnpm dev:worker:otel` or `pnpm dev:worker:gateway` when you need one Worker on an external local port.
- Verbose API Worker logs: `wrangler dev --config services/cloudflare/wrangler.api.toml --log-level debug`

If platform bindings behave differently from production, run Wrangler against
Cloudflare's remote development runtime:

```bash
wrangler dev --config services/cloudflare/wrangler.api.toml --remote
wrangler dev --config services/cloudflare/wrangler.otel.toml --remote
wrangler dev --config services/cloudflare/wrangler.gateway.toml --remote
```

## Cloudflare Deployment Reference

The open-source deployment uses **provon-demo-\*** resources and is independent of the private SaaS. Every Worker and Pages entry, binding and resource configuration is owned by this repository. The private version retains the original provon-\* names.

Fill actual Demo coordinates in the ignored root-level `resources.local.json`; the release commands combine them with this repository's Wrangler templates:

```bash
pnpm release:plan
pnpm release:dry-run
pnpm release:build
pnpm release:check
pnpm release:publish
```

Resource creation, current-baseline D1 initialization, secret provisioning and image builds are separate commands, never implicit in publish. See [Cloudflare release](scripts/release/README.md) for bindings, commands, preflight and explicit CI deployment. A Worker compile is not a real Cloudflare deployment or asynchronous pipeline acceptance test.

## Publishing SDKs

The SDKs version independently of the server. `.github/workflows/release-sdk.yml` publishes them from matching tags or via **Actions → Release SDKs → Run workflow** (with a `dry_run` option).

| SDK        | Package                           | Version source                | Release trigger / tag | Registry auth                                    |
| ---------- | --------------------------------- | ----------------------------- | --------------------- | ------------------------------------------------ |
| TypeScript | `@provon/sdk`                     | `sdk/typescript/package.json` | `sdk-ts/vX.Y.Z`       | `NPM_TOKEN` repository secret                    |
| Python     | `provon`                          | `sdk/python/pyproject.toml`   | `sdk-py/vX.Y.Z`       | PyPI OIDC trusted publisher, or `PYPI_API_TOKEN` |
| Go         | `github.com/provon/provon/sdk/go` | `sdk/go/go.mod` (module path) | `sdk/go/vX.Y.Z`       | None — Go modules are consumed from VCS          |

Before tagging, bump the version in the package manifest; the workflow fails if the tag does not match it. For Go, because the module lives in the `sdk/go` subdirectory, the semver tag **must** carry that prefix (`sdk/go/v0.1.0`); a plain `v0.1.0` tag does not make `go get github.com/provon/provon/sdk/go@latest` resolve a stable release.

One-time registry setup: add the `NPM_TOKEN` secret, and either configure PyPI trusted publishing for this repository/workflow or add `PYPI_API_TOKEN`. The main server/image release remains `.github/workflows/release.yml`, triggered by a root `vX.Y.Z` tag.

## Testing Workflow

Before opening a pull request, run the same checks the GitHub CI expects.

### Recommended pre-PR sequence

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

### Cloudflare local test chain

The default workspace build verifies the Node adapter. The Cloudflare chain
also runs runtime-agnostic packages in a Workers isolate, the Worker package
typecheck, the Worker entrypoint tests, and Wrangler dry-run size budgets
against tracked example configs:

```bash
pnpm test:cf
```

To validate your local untracked Wrangler configs as well, run:

```bash
pnpm test:cf:local
```

This command first checks that the local config shape still matches the tracked
examples, then runs Wrangler dry-runs against the local configs.

The local integration test requires no Cloudflare credentials and never reads
developer `.dev.vars` or untracked Wrangler configs. It materializes temporary
configs from the tracked examples, applies the production D1 migration into an
isolated state directory, starts the API, OTel, Gateway, Jobs, and test
Telemetry Workers with `wrangler dev --local`, then verifies authenticated API,
Basin SQL, Queue, and Warehouse service-binding paths:

```bash
pnpm test:cf:integration
```

Set `WORKER_INTEGRATION_VERBOSE=1` to stream Wrangler logs while the test runs.

## Fast Path for Small Changes

If your change is tightly scoped, you can run a narrower command first, for
example:

```bash
pnpm --filter @provon/tenancy test
pnpm --filter @provon/node-server typecheck:workbench
```

Before submitting the PR, still run the full workflow above unless you are
certain the change is isolated.

## CI Reference

GitHub Actions currently runs:

- `pnpm install --frozen-lockfile`
- `pnpm lint`
- `pnpm build`
- `pnpm typecheck`
- `pnpm test`
- `pnpm --filter @provon/cloudflare build:workbench`
- `pnpm test:cf`

Cloudflare deployment is an explicitly triggered workflow and uses only this repository's Demo resource configuration.

Keeping local verification aligned with this list is the easiest way to avoid
CI surprises.
