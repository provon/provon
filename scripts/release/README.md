# Standalone Cloudflare Releases

This repository owns the full deployment composition, resource templates, and release entrypoints for this deployment flavor; the plain `publish` command only consumes pinned artifacts — it does not build dependencies on-site and does not deploy across repositories. Public Provon keeps publishing Node images, native packages, and the Cloudflare Demo; the private SaaS supports Cloudflare only.

## Naming and Configuration

| Resource                          | SaaS                                                                                                                                  | Public Demo                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Workers                           | provon-api, gateway, otel, mcp, telemetry-pipeline, diagnostics, maintenance, telemetry-warehouse (each carries the `provon-` prefix) | matching `provon-demo-\*` names                                |
| Pages                             | provon-app                                                                                                                            | provon-demo-app                                                |
| D1                                | provon-meta, provon-metering, provon-billing                                                                                          | provon-demo-meta, provon-demo-metering; no commercial database |
| R2 / Queue / DLQ / KV / Container | the original `provon-\*` names                                                                                                        | matching `provon-demo-\*` names                                |

Neutral binding keys and Durable Object class names are unchanged; isolation relies on actual resource names, IDs, and the owning Worker script namespace. SaaS keeps the legacy resource coordinates from the original public repository; Demo IDs remain unconfigured until provided, never reusing real SaaS IDs and never calling commercial endpoints, providers, or the ledger.

Wrangler templates declare the bindings, defaults, public custom-domain routes, and all Worker vars. Tracked templates use `*.example.toml`; rendered deployment configs keep the plain `*.toml` names and stay ignored. Real coordinates live in the root-level ignored `resources.local.json`: accountId, databases, and kv; the Basin SQL account ID and account-scoped Catalog/R2 warehouse coordinates derive from `accountId`. Public origins derive from the tracked custom-domain routes and the Workbench URL declared in the API template, so the resource file cannot override them. Commands read it by default; `--resources path.json` can override it. Origins must be real addresses: empty values and example domains cannot be published. Image-release pinning consumes only `scripts/release/container-lock.json`; image metadata inside the local resources file is ignored.

## Local Verification and Release

`graph.json` is the single manifest of the Worker set, template paths, and `validation` (gzip budgets, forbidden bundled inputs); Cloudflare validation scripts derive targets directly from it. Every newly added plain Worker must declare a budget as well, otherwise validation fails. Warehouse configuration is likewise derived from the graph; container images still go through independent pin validation.

The Pipeline's `queueRoles` reference this repository's queue resources; rendering emits the `PROVON_TELEMETRY_QUEUE_NAMES` JSON with the roles `ingest`, `gateway-telemetry`, and `telemetry-summary`. Runtime code never hard-codes Demo/SaaS resource names; missing or duplicate mappings are rejected. When template consumers disagree with the graph, rendering fails; deployment resources cannot override this derived mapping, and using the Wrangler templates directly must still keep the variables consistent with the consumers.

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm release:test
corepack pnpm release:plan
corepack pnpm release:dry-run
corepack pnpm release:build
corepack pnpm release:archive
corepack pnpm release:check
corepack pnpm release:publish
corepack pnpm release:verify
```

`plan` prints the names, bindings, and missing configuration. `dry-run` actually compiles every Worker without uploading; the compile step omits Container declarations to avoid triggering Docker, and cannot substitute for image or live-resource acceptance. `build` uses installed dependencies to produce pinned Worker and Pages outputs and writes the targets and SHA-256 manifest into `release/bundle.json`; `provenance.source` records the producer, the git revision/dirty flag of the consumed source in this repository, and per-relative-path contentHash — no local absolute paths. `publish` reads no source and builds nothing on-site. The entire `release/` directory is reproducible build output ignored by Git.

`release:archive` registers the CLI + Node Server platform archives (`dist/release/provon-<ver>-<platform>.tar.gz`, produced independently by `scripts/release/package-release.ts`) into the same `release/bundle.json` under `archives[]`: relative path, full SHA-256, version, platform, and producer; `check` validates that both `assets[]` and `archives[]` exist and match their digests, with no second lock file. Archives are not built on-site by `publish`.

Pages is a static SPA artifact: `release/pages/index.html` plus `_app` assets, with `_redirects` providing the client-side routing fallback. A thin Pages Functions gate (`_worker.js` + `_routes.json`) checks for a workspace session cookie and returns a 303 before the shell is served; the SPA route load remains the authoritative session check. It performs no rendering and carries no SvelteKit server. The browser API origin is the API Worker's custom-domain route; there is no fallback to SaaS domains.

`check` validates pinned artifacts together with real deployment configuration. `publish` uploads built artifacts without on-site building/packaging of public dependencies and without implicitly creating resources, initializing D1, or writing secrets. All preflight checks run before the first upload; services release in dependency order and stop immediately on failure, recording what succeeded and what failed. `--only api` publishes only the named service but still checks its dependencies; the first release uses the full set.

`verify` actually probes the custom-domain origins' health endpoints; it does not represent full business acceptance. Internal services without a public origin must be checked separately through real Service Bindings; skipped checks must not be treated as passing. The optional `release:isolation --other /path/to/other/repo` command verifies that the two flavors' resource names, D1/KV IDs, and R2 coordinates do not overlap; it is not a release dependency.

## Resource, Data, and Secret Separation

```bash
corepack pnpm release:resources
# Use --apply --names only when a named resource is confirmed to be missing
corepack pnpm release:resources --apply --names provon-demo-meta
corepack pnpm release:db-init --remote
corepack pnpm release:secrets --only api --file secrets.api.json
```

Public Demo names must be changed to `provon-demo-\*`. `resources` lists the actual commands by default; creation returns IDs that must be filled back into this repository's configuration. Basin Catalog enablement and Pages creation are part of the resource-preparation checklist; lifecycle rules, snapshot retention, and compression are separate operations and are not executed implicitly by `publish`.

Secrets come from ignored `secrets.*.json` files or CI secrets and are never written into coordinates, artifact manifests, logs, or image locks. PROVON_AUTH_SECRET values required for a given version are identical within that version, while the two flavors keep independent secrets. Basin SQL/Catalog, Stripe, Provider, and identity credentials are delivered only to the services that actually consume them. Development has no historical migrations or compatibility shims; D1 SQL maintains only the current initialization baseline.

## Container

The container producer records only relative-source provenance; it never commits a build-context snapshot or retains a context tarball.

- The Demo `container-executor.source` uses this repository's own `services/cloudflare` sources (the Dockerfile and the `containers/telemetry-warehouse-executor/` crate source).
- `release:container:record` writes metadata only: it tracks the complete crate source (Dockerfile + `Cargo.toml`/`Cargo.lock`/`src`/`tests`/`README`, 16 files in total) and computes content sha256, the git revision, and the dirty-worktree flag; `dockerCopies` lists separately the actual COPY subset used by the Dockerfile (`Cargo.toml`, `Cargo.lock`, `src`), ensuring the hash never omits build inputs. The record is written to the `source` block of `scripts/release/container-lock.json`; it stores no local absolute paths and packages no assets. CI replays the same source at the pinned revision.

```bash
corepack pnpm release:container:record
corepack pnpm release:container:check
corepack pnpm release:container:status
corepack pnpm release:container:build      # producer only; runs when the daemon is online
corepack pnpm release:container:build --push
corepack pnpm release:container:pin IMAGE_WITH_REAL_SHA256
```

Plain `release:publish` does not build images; it only consumes the pinned `reference@digest` from `container-lock.json.image`. `pin` must use the registry.cloudflare.com image reference and sha256 of a real production build; image metadata in `resources.local.json` is not consumed and cannot fill an empty lock. When the daemon is not running, `build` reports `NOTBUILT` explicitly rather than filling a fake digest; the Demo uses independent image names.

## Acceptance and Rollback

Local acceptance covers frozen installs, type/build checks, domain and D1/DO/auth regressions, compilation of every Worker, the actual reference closure, and isolation between the two flavors. Production additionally requires verifying Pages sessions, the Gateway and wallet, OTel→Queue→Warehouse→Basin SQL, diagnostics, and payments/webhooks; nothing not actually published may be claimed as live.

Each repository's release workflow is triggered explicitly and builds in this repository; coordinates and deployment credentials come from this repository's secrets. The open-source Node tag release remains. Application rollback does not automatically roll back D1 rows, R2 objects, Queues, DOs, or secrets; data rollback is not promised, and failures are not worked around by deleting and recreating resources.
