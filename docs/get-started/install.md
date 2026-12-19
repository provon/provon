---
description: Install Provon managed, via the one-line installer, Docker Compose, or from source — options, layout, ports, services, and verification.
updated: 2026-12-19
---

# Install Provon

Managed needs no infrastructure; the installer and Docker run the full Node stack; source is for
contributors.

```mermaid
flowchart TD
  Q{"Where do you want Provon?"}
  Q -->|"No infrastructure"| M["Managed Workbench"]
  Q -->|"One command"| I["install.sh / install.ps1"]
  Q -->|"Docker + volume"| D["Docker Compose"]
  Q -->|"Contribute"| S["Source · pnpm dev"]
  I --> R["127.0.0.1:3000"]
  D --> R
  S --> R2["Workbench 3000 · API 3001"]
```

| Path                                                                 | Best for                                |
| -------------------------------------------------------------------- | --------------------------------------- |
| [Managed](#managed-provon)                                           | Fastest start, no infrastructure        |
| [Docker Compose](../self-hosting/node.md#docker-compose-recommended) | One-command stack with persisted volume |
| [Self-hosted installer](#self-hosted-installer)                      | Own machine or Linux host               |
| [Source development](#source-development)                            | Contributing or customizing             |

## Managed Provon

<Steps>
  <Step title="Open the Workbench">
    Sign in at your Workbench; the public demo uses **Open demo** on provon.dev.
  </Step>
  <Step title="Complete onboarding">
    Follow [Workbench onboarding](./workbench-onboarding.md): workspace, connect, rule, discover.
  </Step>
  <Step title="Copy the key">
    The project API key is shown once.
  </Step>
</Steps>

## Self-hosted installer

Downloads a release archive, places CLI and Node server under a prefix, creates data directories,
and generates a ready-to-source `env` file.

**Prerequisites:** macOS/Linux for `install.sh` (other OSes rejected), Windows for `install.ps1`;
Node 22+ (installer downloads Node **22.11.0** into `<prefix>/node` if needed); `curl`, `tar`,
`openssl` (macOS/Linux); PowerShell 5.1+ (Windows).

<Tabs group="os">

<Tab label="macOS / Linux">

```bash
curl -fsSL https://provon.dev/install.sh | sh
```

</Tab>

<Tab label="Windows PowerShell">

```powershell
irm https://provon.dev/install.ps1 | iex
```

</Tab>

</Tabs>

### What it does

1. Resolves the latest release, pinned `--version`/`-Version`, or `--tarball`/`-Tarball`; before the
   first GitHub Release it builds from `main` (`--source-ref`/`-SourceRef`), and
   `--source-dir`/`-SourceDir` builds a local checkout.
2. Release installs download the GitHub archive and verify SHA256 unless `--skip-checksum`/
   `-SkipChecksum`; source installs run pnpm build and assemble the same prefix.
3. Extracts `provon` and `provon-server` into `<prefix>/bin`; ensures Node 22+ (22.11.0 into
   `<prefix>/node`); generates `<prefix>/env` (`env.ps1` on Windows, shell mode `600`) with a random
   auth secret and local paths; creates `<data-dir>/logs` and `<data-dir>/blobs`.
4. Prompts to add `<prefix>/bin` to shell startup (macOS/Linux) or user `PATH` (Windows);
   `--yes`/`-Yes` accepts.

### Options

| `install.sh`          | `install.ps1`       | Environment variable     | Default                               |
| --------------------- | ------------------- | ------------------------ | ------------------------------------- |
| `--version <v>`       | `-Version <v>`      | `PROVON_VERSION`         | Latest GitHub release                 |
| `--prefix <path>`     | `-Prefix <path>`    | `PROVON_PREFIX`          | `~/.provon` / `%USERPROFILE%\.provon` |
| `--data-dir <path>`   | `-DataDir <path>`   | `PROVON_DATA_DIR`        | `<prefix>/data`                       |
| `--tarball <path>`    | `-Tarball <path>`   | `PROVON_TARBALL`         | Download from GitHub                  |
| `--from-source`       | `-FromSource`       | `PROVON_FROM_SOURCE=1`   | Auto source fallback                  |
| `--source-ref <ref>`  | `-SourceRef <ref>`  | `PROVON_SOURCE_REF`      | `main`                                |
| `--source-dir <path>` | `-SourceDir <path>` | `PROVON_SOURCE_DIR`      | Download source archive               |
| `--skip-checksum`     | `-SkipChecksum`     | `PROVON_SKIP_CHECKSUM=1` | Checksum verified                     |
| `--dry-run`           | `-DryRun`           | `PROVON_DRY_RUN=1`       | Execute changes                       |
| `-y`, `--yes`         | `-Yes`              | `PROVON_YES=1`           | Interactive confirmation              |
| `--daemon`            | —                   | `PROVON_DAEMON=1`        | Off (manual start)                    |

`--daemon` is macOS/Linux only; Windows has no daemon option.

### Layout and start

| Item         | Path                                                                     |
| ------------ | ------------------------------------------------------------------------ |
| CLI / server | `<prefix>/bin/provon` · `provon-server` (`provon-server.cmd` on Windows) |
| Env          | `<prefix>/env`; Windows also `<prefix>/env.ps1`                          |
| Data         | `<data-dir>` with `logs/`, `blobs/`                                      |
| Bundled Node | `<prefix>/node` (when downloaded)                                        |

<Tabs group="os-start">

<Tab label="macOS / Linux">

```bash
source ~/.provon/env
~/.provon/bin/provon-server
```

</Tab>

<Tab label="Windows PowerShell">

```powershell
& "$env:USERPROFILE\.provon\env.ps1"
& "$env:USERPROFILE\.provon\bin\provon-server.cmd"
```

</Tab>

</Tabs>

**Background service (`--daemon`, macOS/Linux only):** launchd agent `dev.provon.provon-server`
(`launchctl`) on macOS; `provon-server.service` (`systemctl --user`) on Linux — run
`loginctl enable-linger <user>` to survive logout. There is no `provon-server stop`: use `Ctrl+C`,
`launchctl unload`, or `systemctl --user stop`. The production installer binds
`http://127.0.0.1:3000` by default (`PROVON_HTTP_PORT`); open the Workbench URL printed in logs.
Operations: [Self-hosting overview](../self-hosting/index.md).

### Verify

```bash
~/.provon/bin/provon --version
curl -fsS http://127.0.0.1:3000/ >/dev/null && echo "Workbench reachable"
```

## Source development

Prerequisites: Node 22+ and pnpm **10.33.0** (the repo pins `packageManager: pnpm@10.33.0`;
`corepack` provisions it).

```bash
git clone https://github.com/provon/provon
cd provon && pnpm install && pnpm dev
```

| Component  | Default port           | Override                                        |
| ---------- | ---------------------- | ----------------------------------------------- |
| Workbench  | `3000`                 | `pnpm dev -- --port 3100` or `PROVON_HTTP_PORT` |
| API server | `3001` (Workbench + 1) | `PROVON_DEV_API_PORT`                           |

Data lives under `.provon/data/` (metadata/SQLite), DuckDB (telemetry), `.provon/blobs/`;
`.env.local` is read automatically.

**Demo tour (empty databases only):** `pnpm seed:demo` (refuses non-empty metadata/metering/
telemetry DBs), then `pnpm dev`; sign in `demo@provon.dev` / `provon123`.

## CLI against a deployment

The installer includes the CLI. CLI-only:

```bash
curl -fsSL https://provon.dev/install.sh | sh          # macOS / Linux
pnpm --filter @provon/cli build                       # or build from repo
node cli/dist/bin.js --help
```

```bash
export PROVON_API_KEY="your_project_api_key"
export PROVON_API_URL="https://<your-provon-api-origin>"   # no /v1; CLI adds it
provon auth login                                          # or browser sign-in
```

See [CLI authentication](../cli/authentication.md) and [CLI overview](../cli/index.md).

## Troubleshooting

| Symptom                     | Cause                         | Fix                                                                    |
| --------------------------- | ----------------------------- | ---------------------------------------------------------------------- |
| `provon: command not found` | PATH not updated              | Reopen shell; `source ~/.provon/env`; use `<prefix>/bin/provon`        |
| Node below 22               | System Node old               | Re-run installer for `<prefix>/node`, or upgrade                       |
| Unsupported OS exit         | `install.sh` macOS/Linux only | Use `install.ps1` on Windows                                           |
| Port 3000 in use            | Another process               | Set `PROVON_HTTP_PORT` in the env file                                 |
| Service stops at logout     | Linger off                    | `loginctl enable-linger <user>`                                        |
| Checksum failure            | Bad/tampered tarball          | Re-download without `--skip-checksum`; never bypass on untrusted files |

More: [full troubleshooting](./troubleshooting.md).

## Next

<CardGrid columns="3">
  <Card title="Quickstart" icon="rocket" href="./quickstart.md" desc="Working guard loop in ~10 minutes."/>
  <Card title="Onboarding" icon="sparkles" href="./workbench-onboarding.md" desc="The four-step in-product tour."/>
  <Card title="Core concepts" icon="book-open" href="./core-concepts.md" desc="Projects, traces, rules, findings, memories."/>
</CardGrid>
