# Provon Installers

Public one-line installers for Provon releases.

## Quick install

### macOS / Linux

```bash
curl -fsSL https://provon.dev/install.sh | sh
```

### Windows

```powershell
irm https://provon.dev/install.ps1 | iex
```

## Files

| File          | Purpose                                    |
| ------------- | ------------------------------------------ |
| `install.sh`  | POSIX shell installer for Linux and macOS. |
| `install.ps1` | PowerShell installer for Windows.          |

## What the installers do

1. Resolve the install payload: a pinned `--version` / `-Version`, the latest GitHub Release, or — when no Release exists yet — a source build from `main` (or `--source-ref` / `-SourceRef`).
2. For release installs, download the platform-specific archive from GitHub Releases and verify its SHA256 checksum.
3. For source installs, download the source archive (or use `--source-dir` / `-SourceDir`), run `pnpm install` and the CLI/node-server builds, then `pnpm deploy` the two packages into the prefix and copy `scripts/release/templates`.
4. Extract or assemble the CLI and Node server.
5. Ensure Node.js 22+ is available (download a private copy if needed; source builds use corepack to provision pnpm).
6. Generate `env` (and `env.ps1` on Windows) with random secrets and local paths for all six stores.
7. Optionally add the `bin` directory to PATH.

## Pre-release / no GitHub Release

Before the first tagged Release, the one-line installer does not fail: `releases/latest` returns 404 and the installer transparently builds from the `main` source archive. This requires Node 22+ and network access to npm. For an offline or local checkout, pass `--source-dir` (shell) or `-SourceDir` (PowerShell). Use `--from-source` / `-FromSource` to force a source build even after Releases exist.

## Options

Both installers support equivalent options via CLI flags or environment variables:

| Shell (`install.sh`) | PowerShell (`install.ps1`) | Environment variable     | Default                               |
| -------------------- | -------------------------- | ------------------------ | ------------------------------------- |
| `--version VERSION`  | `-Version VERSION`         | `PROVON_VERSION`         | latest release                        |
| `--prefix PATH`      | `-Prefix PATH`             | `PROVON_PREFIX`          | `~/.provon` / `%USERPROFILE%\.provon` |
| `--data-dir PATH`    | `-DataDir PATH`            | `PROVON_DATA_DIR`        | `<prefix>/data`                       |
| `--tarball PATH`     | `-Tarball PATH`            | `PROVON_TARBALL`         | download from GitHub                  |
| `--from-source`      | `-FromSource`              | `PROVON_FROM_SOURCE=1`   | auto fallback when no Release         |
| `--source-ref REF`   | `-SourceRef REF`           | `PROVON_SOURCE_REF`      | `main`                                |
| `--source-dir PATH`  | `-SourceDir PATH`          | `PROVON_SOURCE_DIR`      | download source archive               |
| `--skip-checksum`    | `-SkipChecksum`            | `PROVON_SKIP_CHECKSUM=1` | verify checksum                       |
| `--dry-run`          | `-DryRun`                  | `PROVON_DRY_RUN=1`       | execute                               |
| `-y` / `--yes`       | `-Yes`                     | `PROVON_YES=1`           | prompt when interactive               |

## Development notes

- Keep `install.sh` and `install.ps1` behavior symmetric. If you add an option to one, add the equivalent to the other.
- These scripts are copied verbatim into GitHub Release assets by `.github/workflows/release.yml` so that `https://provon.dev/install.sh` and `https://provon.dev/install.ps1` can serve them directly.
- The actual per-platform binaries live in the release archives (`provon-<version>-<os>-<arch>.tar.gz` or `.zip`), not in this directory.
