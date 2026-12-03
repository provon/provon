# Repository Scripts

Repository automation is grouped by responsibility. Public commands are exposed from the root
`package.json`; callers should use those commands instead of depending on file paths.

## Layout

| Directory      | Responsibility                                                               |
| -------------- | ---------------------------------------------------------------------------- |
| `benchmarks/`  | Repeatable performance and throughput measurements                           |
| `checks/`      | Fast, deterministic repository policy checks                                 |
| `cloudflare/`  | Cloudflare development, validation, integration, operations, and smoke tests |
| `development/` | Local development process orchestration                                      |
| `evaluations/` | External benchmark adapters and scoring workflows                            |
| `gateway/`     | Gateway catalog maintenance and code generation                              |
| `release/`     | Release artifact assembly and packaging                                      |
| `seeds/`       | Deterministic development and test data initialization                       |
| `tooling/`     | Small infrastructure helpers used by multiple responsibility areas           |

Cloudflare-only helpers live in `cloudflare/lib/`. They are not general repository utilities.

## Conventions

- Use TypeScript with `tsx` for all workspace automation under `scripts/`; plain JavaScript
  source (`.js` / `.mjs` / `.cjs`) is not allowed here. `checks/script-layout.ts` enforces the
  allowed file kinds: TypeScript source, colocated tests and TS config (`.ts`), data and
  configuration payloads (`.json`), documentation (`.md`), and shell wrappers / install
  templates (`.sh` / `.ps1` / `.cmd`); release install templates keep their shell / unit-file
  shapes. Colocated unit tests run through the shared Vitest config
  (`scripts/vitest.config.ts`). Product package-local generator scripts and built JavaScript
  outputs live outside `scripts/` and are governed by their own package rules.
- Name files by the task or resource inside their responsibility directory. The directory already
  supplies context, so avoid prefixes such as `check-`, `dev-`, or `cloudflare-`.
- Resolve repository paths through `tooling/repository.ts`; do not derive the root from the current
  working directory or duplicate relative-depth calculations.
- Keep public command names stable in `package.json`. Internal scripts may call another public
  command when that command is the supported workflow boundary.
- Put reusable mechanics in `tooling/`; keep domain workflows in their owning directory.
- Add new top-level responsibility directories to `checks/script-layout.ts`.

## Dependency Checks

- `pnpm check:layers` enforces dependency direction between workspace packages and detects
  runtime package dependency cycles.
- `pnpm check:api-cycles` checks relative TypeScript imports inside `packages/api/src`, excluding
  `*.test.ts`. Runtime cycles (value imports, re-exports and dynamic imports) fail the check;
  cycles formed only by erased type-only edges are reported as non-blocking notes. It runs inside
  `pnpm lint` and stays directly runnable as a focused diagnostic.

## Model Catalog Updates

`pnpm gateway-models:sync` rebuilds `packages/model-pricing/src/catalog/` exclusively from the
`vercel` dataset in `https://models.dev/api.json`. Use `--dry-run` to preview changes or
`--input=<path>` to regenerate from a downloaded models.dev JSON snapshot. Models and price
buckets absent from that dataset are not retained; missing costs remain unavailable, never zero.
The generator removes obsolete files bearing its generated-file header and preserves other files.

## Verification

```bash
pnpm check:script-layout
pnpm typecheck:scripts
pnpm test:scripts
pnpm lint
```
