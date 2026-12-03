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

1. Resolve the latest Provon release (or use `--version` / `-Version`).
2. Download the platform-specific release archive from GitHub Releases.
3. Verify the SHA256 checksum.
4. Extract the CLI and Node server.
5. Ensure Node.js 22+ is available (download a private copy if needed).
6. Generate `env` (and `env.ps1` on Windows) with random secrets and local paths.
7. Optionally add the `bin` directory to PATH.

## Options

Both installers support equivalent options via CLI flags or environment variables:

| Shell (`install.sh`) | PowerShell (`install.ps1`) | Environment variable     | Default                               |
| -------------------- | -------------------------- | ------------------------ | ------------------------------------- |
| `--version VERSION`  | `-Version VERSION`         | `PROVON_VERSION`         | latest release                        |
| `--prefix PATH`      | `-Prefix PATH`             | `PROVON_PREFIX`          | `~/.provon` / `%USERPROFILE%\.provon` |
| `--data-dir PATH`    | `-DataDir PATH`            | `PROVON_DATA_DIR`        | `<prefix>/data`                       |
| `--tarball PATH`     | `-Tarball PATH`            | `PROVON_TARBALL`         | download from GitHub                  |
| `--skip-checksum`    | `-SkipChecksum`            | `PROVON_SKIP_CHECKSUM=1` | verify checksum                       |
| `--dry-run`          | `-DryRun`                  | `PROVON_DRY_RUN=1`       | execute                               |
| `-y` / `--yes`       | `-Yes`                     | `PROVON_YES=1`           | prompt when interactive               |

## Development notes

- Keep `install.sh` and `install.ps1` behavior symmetric. If you add an option to one, add the equivalent to the other.
- These scripts are copied verbatim into GitHub Release assets by `.github/workflows/release.yml` so that `https://provon.dev/install.sh` and `https://provon.dev/install.ps1` can serve them directly.
- The actual per-platform binaries live in the release archives (`provon-<version>-<os>-<arch>.tar.gz` or `.zip`), not in this directory.
