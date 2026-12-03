#!/bin/sh
# Provon installer: CLI + Node server.
# Usage: curl -fsSL https://provon.dev/install.sh | sh
# Options (also env vars with PROVON_ prefix, upper-snake):
#   --version VERSION    Version to install (default: latest GitHub release)
#   --prefix PATH        Install prefix (default: ~/.provon)
#   --daemon             Install and start a systemd/launchd service
#   --data-dir PATH      Data directory (default: ~/.provon/data)
#   --tarball PATH       Use local tarball instead of downloading
#   --skip-checksum      Skip SHA256 verification
#   --dry-run            Print actions without executing
#   -y, --yes            Non-interactive mode

set -u

# Defaults
PROVON_VERSION="${PROVON_VERSION:-}"
PROVON_PREFIX="${PROVON_PREFIX:-$HOME/.provon}"
PROVON_DAEMON="${PROVON_DAEMON:-0}"
PROVON_DATA_DIR="${PROVON_DATA_DIR:-}"
PROVON_TARBALL="${PROVON_TARBALL:-}"
PROVON_SKIP_CHECKSUM="${PROVON_SKIP_CHECKSUM:-0}"
PROVON_DRY_RUN="${PROVON_DRY_RUN:-0}"
PROVON_YES="${PROVON_YES:-0}"

# When piped from curl, stdin is not a terminal; switch to non-interactive mode.
if [ ! -t 0 ] && [ "$PROVON_YES" != "1" ]; then
  PROVON_YES=1
fi

GITHUB_REPO="provon/provon"
INSTALL_NAME="provon"
REQUIRED_NODE_MAJOR=22

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m==>\033[0m %s\n' "$*" >&2; }
error() { printf '\033[1;31m==>\033[0m %s\n' "$*" >&2; }

command_exists() { command -v "$1" >/dev/null 2>&1; }

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --version) PROVON_VERSION="$2"; shift 2 ;;
      --prefix) PROVON_PREFIX="$2"; shift 2 ;;
      --daemon) PROVON_DAEMON=1; shift ;;
      --data-dir) PROVON_DATA_DIR="$2"; shift 2 ;;
      --tarball) PROVON_TARBALL="$2"; shift 2 ;;
      --skip-checksum) PROVON_SKIP_CHECKSUM=1; shift ;;
      --dry-run) PROVON_DRY_RUN=1; shift ;;
      -y|--yes) PROVON_YES=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) error "Unknown option: $1"; usage; exit 1 ;;
    esac
  done
}

usage() {
  cat <<'EOF'
Provon installer

Options:
  --version VERSION            Version to install (default: latest GitHub release)
  --prefix PATH                Install prefix (default: ~/.provon)
  --daemon                     Install and start a systemd/launchd service
  --data-dir PATH              Data directory (default: ~/.provon/data)
  --tarball PATH               Use local tarball instead of downloading
  --skip-checksum              Skip SHA256 verification
  --dry-run                    Print actions without executing
  -y, --yes                    Non-interactive mode

Environment variables:
  PROVON_VERSION, PROVON_PREFIX, PROVON_DAEMON, PROVON_DATA_DIR,
  PROVON_TARBALL, PROVON_SKIP_CHECKSUM, PROVON_DRY_RUN, PROVON_YES
EOF
}

detect_platform() {
  _os=$(uname -s | tr '[:upper:]' '[:lower:]')
  _arch=$(uname -m)
  case "$_os" in
    linux) OS=linux ;;
    darwin) OS=darwin ;;
    *) error "Unsupported operating system: $_os"; exit 1 ;;
  esac
  case "$_arch" in
    x86_64) ARCH=amd64 ;;
    amd64) ARCH=amd64 ;;
    arm64) ARCH=arm64 ;;
    aarch64) ARCH=arm64 ;;
    *) error "Unsupported architecture: $_arch"; exit 1 ;;
  esac
}

resolve_version() {
  if [ -n "$PROVON_VERSION" ]; then
    VERSION="$PROVON_VERSION"
    return
  fi
  if ! command_exists curl; then
    error "curl is required to resolve the latest release"; exit 1
  fi
  log "Resolving latest Provon release..."
  VERSION=$(curl -fsSL "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')
  if [ -z "$VERSION" ]; then
    error "Could not resolve latest release"; exit 1
  fi
  log "Latest release: v${VERSION}"
}

download() {
  _url="$1"
  _dst="$2"
  if command_exists curl; then
    curl -fsSL "$_url" -o "$_dst"
  elif command_exists wget; then
    wget -q "$_url" -O "$_dst"
  else
    error "curl or wget is required"; exit 1
  fi
}

fetch_tarball() {
  if [ -n "$PROVON_TARBALL" ]; then
    TARBALL_PATH="$PROVON_TARBALL"
    CHECKSUM_PATH=""
    return
  fi

  _asset="provon-${VERSION}-${OS}-${ARCH}.tar.gz"
  _base="https://github.com/${GITHUB_REPO}/releases/download/v${VERSION}"
  TARBALL_URL="${_base}/${_asset}"
  CHECKSUM_URL="${_base}/${_asset}.sha256"

  _tmp=$(mktemp -d)
  TARBALL_PATH="${_tmp}/${_asset}"
  CHECKSUM_PATH="${_tmp}/${_asset}.sha256"

  log "Downloading ${_asset}..."
  run download "$TARBALL_URL" "$TARBALL_PATH"

  if [ "$PROVON_SKIP_CHECKSUM" != "1" ]; then
    log "Downloading checksum..."
    run download "$CHECKSUM_URL" "$CHECKSUM_PATH"
  fi
}

verify_checksum() {
  [ "$PROVON_SKIP_CHECKSUM" = "1" ] && return 0
  [ -z "$CHECKSUM_PATH" ] && return 0
  if ! command_exists shasum && ! command_exists sha256sum; then
    warn "No sha256 tool found; skipping verification"
    return 0
  fi
  log "Verifying SHA256 checksum..."
  run sh -c "cd \"$(dirname "$TARBALL_PATH")\" && (sha256sum -c \"$(basename "$CHECKSUM_PATH")\" 2>/dev/null || shasum -a 256 -c \"$(basename "$CHECKSUM_PATH")\")"
}

run() {
  if [ "$PROVON_DRY_RUN" = "1" ]; then
    printf '    %s\n' "$*"
    return 0
  fi
  "$@"
}

run_sh() {
  if [ "$PROVON_DRY_RUN" = "1" ]; then
    printf '    sh -c %s\n' "$1"
    return 0
  fi
  sh -c "$1"
}

# Values shared by the env file and the daemon units, so the env file and the
# Escape a value for the right-hand side of a `s|...|...|g` sed command, so
# literal backslashes, & (whole-match) and the | delimiter in paths/secrets are
# emitted verbatim instead of being interpreted by sed.
_sed_repl() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/&/\\&/g' -e 's/|/\\|/g'
}

# Escape a value for embedding inside single quotes in a sourced env file.
# Inside single quotes everything ($, backtick, \) is literal except the single
# quote itself, which is rewritten as: close-quote, escaped quote, open-quote.
_sh_safe() {
  printf '%s' "$1" | sed "s/'/'\\\\''/g"
}

# Escape a value for embedding inside the XML plist <string> elements.
_xml_escape() {
  printf '%s' "$1" | sed \
    -e 's/&/\&amp;/g' \
    -e 's/</\&lt;/g' \
    -e 's/>/\&gt;/g' \
    -e 's/"/\&quot;/g' \
    -e "s/'/\&#39;/g"
}

# Values shared by the env file and the daemon units, so the env file and the
# systemd/launchd unit always carry the same PROVON_AUTH_SECRET. Reuses a secret
# already present in a prior env file instead of generating a divergent one.
# R_* hold the already-escaped substitution values for render_template; callers
# rendering XML (the launchd plist) override them with _xml_escape versions.
install_values() {
  [ -z "$PROVON_DATA_DIR" ] && PROVON_DATA_DIR="${PROVON_PREFIX}/data"
  if [ -z "${_PROVON_SECRET:-}" ]; then
    _existing=$(sed -n -E 's/^[[:space:]]*export[[:space:]]+PROVON_AUTH_SECRET=(.*)$/\1/p' "${PROVON_PREFIX}/env" 2>/dev/null | tail -1)
    _existing=${_existing#\"}; _existing=${_existing%\"}
    if [ -n "$_existing" ]; then
      _PROVON_SECRET="$_existing"
    else
      _PROVON_SECRET=$(openssl rand -base64 32 2>/dev/null || dd if=/dev/urandom bs=32 count=1 2>/dev/null | base64)
    fi
  fi
  [ -z "${_PROVON_USER:-}" ] && _PROVON_USER=$(id -un)
  [ -z "${_PROVON_GROUP:-}" ] && _PROVON_GROUP=$(id -gn)
  R_PREFIX="$PROVON_PREFIX"
  R_DATA="$PROVON_DATA_DIR"
  R_SECRET="$_PROVON_SECRET"
  R_USER="$_PROVON_USER"
  R_GROUP="$_PROVON_GROUP"
}

# Expand every {{PROVON_*}} placeholder in $1 and write the rendered file to $2.
render_template() {
  sed \
    -e "s|{{PROVON_DATA_DIR}}|$(_sed_repl "$R_DATA")|g" \
    -e "s|{{PROVON_PREFIX}}|$(_sed_repl "$R_PREFIX")|g" \
    -e "s|{{PROVON_AUTH_SECRET}}|$(_sed_repl "$R_SECRET")|g" \
    -e "s|{{PROVON_USER}}|$(_sed_repl "$R_USER")|g" \
    -e "s|{{PROVON_GROUP}}|$(_sed_repl "$R_GROUP")|g" \
    "$1" > "$2"
}

check_node() {
  NODE_BIN=""
  if command_exists node; then
    _ver=$(node --version 2>/dev/null | sed 's/^v//')
    _major=$(echo "$_ver" | cut -d. -f1)
    if [ "$_major" -ge $REQUIRED_NODE_MAJOR ]; then
      NODE_BIN=$(command -v node)
    fi
  fi
}

install_node() {
  check_node
  if [ -n "$NODE_BIN" ]; then
    log "Using system Node.js: $NODE_BIN"
    return 0
  fi

  _node_version="22.11.0"
  _node_os="$OS"
  _node_arch="$ARCH"
  [ "$_node_os" = "darwin" ] && [ "$_node_arch" = "amd64" ] && _node_arch="x64"
  [ "$_node_os" = "linux" ] && [ "$_node_arch" = "amd64" ] && _node_arch="x64"
  _node_tar="node-v${_node_version}-${_node_os}-${_node_arch}.tar.gz"
  _node_url="https://nodejs.org/dist/v${_node_version}/${_node_tar}"

  log "Downloading Node.js ${_node_version}..."
  _tmp=$(mktemp -d)
  run download "$_node_url" "${_tmp}/${_node_tar}"
  run tar -xzf "${_tmp}/${_node_tar}" -C "$_tmp"
  run rm -rf "${PROVON_PREFIX}/node"
  run mv "${_tmp}/node-v${_node_version}-${_node_os}-${_node_arch}" "${PROVON_PREFIX}/node"
  run rm -rf "$_tmp"
  NODE_BIN="${PROVON_PREFIX}/node/bin/node"
  log "Node.js installed at ${NODE_BIN}"
}

write_env_file() {
  [ -z "$PROVON_DATA_DIR" ] && PROVON_DATA_DIR="${PROVON_PREFIX}/data"
  _env_template="${PROVON_PREFIX}/install/env"
  _env_file="${PROVON_PREFIX}/env"

  # Refuse to silently rotate the secret when an existing env still carries the
  # legacy AUTH_SECRET key: generating a fresh value would invalidate sessions and
  # every encrypted connector credential. Fail clearly instead of migrating or
  # aliasing at runtime.
  if [ -f "$_env_file" ] \
     && grep -qE '^[[:space:]]*export[[:space:]]+AUTH_SECRET=' "$_env_file" \
     && ! grep -qE '^[[:space:]]*export[[:space:]]+PROVON_AUTH_SECRET=' "$_env_file"; then
    error "Existing ${_env_file} still uses the legacy AUTH_SECRET key."
    error "Rename that line to 'export PROVON_AUTH_SECRET=...' keeping the SAME value, then re-run."
    error "Refusing to generate a new secret (a new value would break sessions and encrypted data)."
    exit 1
  fi

  if [ ! -f "$_env_file" ] || [ "$PROVON_YES" = "1" ]; then
    if [ "$PROVON_DRY_RUN" = "1" ]; then
      log "Would generate ${_env_file} from ${_env_template}"
    else
      install_values
      # env is sourced by a shell: values sit inside template single quotes, so
      # only embedded single quotes need rewriting; spaces stay literal.
      R_PREFIX=$(_sh_safe "$R_PREFIX")
      R_DATA=$(_sh_safe "$R_DATA")
      R_SECRET=$(_sh_safe "$R_SECRET")
      render_template "$_env_template" "$_env_file"
      run chmod 600 "$_env_file"
      log "Generated ${_env_file}"
    fi
  else
    log "Keeping existing ${_env_file}"
  fi

  log "Creating data directories..."
  run mkdir -p "${PROVON_DATA_DIR}/logs"
  run mkdir -p "${PROVON_DATA_DIR}/blobs"
}

install_daemon() {
  [ "$PROVON_DAEMON" != "1" ] && return 0
  case "$OS" in
    linux) install_systemd ;;
    darwin) install_launchd ;;
  esac
}

install_systemd() {
  _unit_dir="${HOME}/.config/systemd/user"
  if [ "$PROVON_DRY_RUN" != "1" ]; then
    install_values
    # systemd unit files split argv in ExecStart and only provide limited
    # escaping inside double quotes. Fail fast on prefixes that cannot be
    # represented, instead of emitting a unit that only fails at load time. A
    # newline would inject extra unit directives (multi-line injection).
    _nl="$(printf '\n')"
    case "$PROVON_PREFIX" in
      *'"'*|*\\*|*"$_nl"*)
        error "Cannot install the systemd unit: PROVON_PREFIX must not contain double-quote, backslash or newline."
        error "Re-run with --prefix pointing to a plain path (spaces are fine)."
        exit 1
        ;;
    esac
    mkdir -p "$_unit_dir"
  fi

  for unit in provon-server; do
    _template="${PROVON_PREFIX}/install/systemd/${unit}.service"
    _dst="${_unit_dir}/${unit}.service"
    log "Installing systemd user unit: ${unit}.service"
    if [ "$PROVON_DRY_RUN" = "1" ]; then
      log "Would render ${_dst}"
    else
      render_template "$_template" "$_dst"
    fi
    if [ "$PROVON_DRY_RUN" != "1" ]; then
      systemctl --user daemon-reload
      systemctl --user enable "${unit}.service"
      systemctl --user restart "${unit}.service"
    fi
  done

  warn "User systemd units require 'loginctl enable-linger $(id -un)' to survive logout."
}

install_launchd() {
  _launch_dir="${HOME}/Library/LaunchAgents"
  if [ "$PROVON_DRY_RUN" != "1" ]; then
    install_values
    mkdir -p "$_launch_dir"
    # The plist is XML: escape paths/secret for <string> elements before render.
    R_PREFIX=$(_xml_escape "$PROVON_PREFIX")
    R_DATA=$(_xml_escape "$PROVON_DATA_DIR")
    R_SECRET=$(_xml_escape "$_PROVON_SECRET")
  fi

  for plist in provon-server; do
    _template="${PROVON_PREFIX}/install/launchd/${plist}.plist"
    _dst="${_launch_dir}/dev.provon.${plist}.plist"
    log "Installing launchd agent: dev.provon.${plist}"
    if [ "$PROVON_DRY_RUN" = "1" ]; then
      log "Would render ${_dst}"
    else
      # The plist embeds PROVON_AUTH_SECRET inline, so it must not be world-readable.
      render_template "$_template" "$_dst"
      chmod 600 "$_dst"
    fi
    if [ "$PROVON_DRY_RUN" != "1" ]; then
      launchctl unload "$_dst" 2>/dev/null || true
      launchctl load -w "$_dst"
    fi
  done
}

update_path() {
  _bin_dir="${PROVON_PREFIX}/bin"
  case "${SHELL:-}" in
    */zsh) _rc="${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash) _rc="${HOME}/.bashrc" ;;
    *) _rc="${HOME}/.profile" ;;
  esac

  if [ -f "$_rc" ] && grep -q "$_bin_dir" "$_rc" 2>/dev/null; then
    log "PATH already configured in $_rc"
    return 0
  fi

  if [ "$PROVON_YES" = "1" ]; then
    _answer="y"
  else
    printf 'Add %s to PATH in %s? [Y/n] ' "$INSTALL_NAME" "$_rc"
    read -r _answer
    _answer=${_answer:-Y}
  fi

  case "$_answer" in
    y|Y|yes|Yes)
      printf '\n# Provon CLI\nexport PATH="%s:$PATH"\n' "$_bin_dir" >> "$_rc"
      log "Updated $_rc"
      ;;
    *) log "Skipped PATH update" ;;
  esac
}

confirm_install() {
  [ "$PROVON_YES" = "1" ] && return 0
  cat <<EOF
Provon will be installed to:
  ${PROVON_PREFIX}
Data directory:
  ${PROVON_DATA_DIR:-${PROVON_PREFIX}/data}
Platform:
  ${OS}/${ARCH}
Version:
  ${VERSION}
Daemon:
  $([ "$PROVON_DAEMON" = "1" ] && echo "yes" || echo "no")
EOF
  printf 'Proceed? [Y/n] '
  read -r _answer
  _answer=${_answer:-Y}
  case "$_answer" in
    y|Y|yes|Yes) ;;
    *) log "Cancelled"; exit 0 ;;
  esac
}

main() {
  parse_args "$@"
  detect_platform
  [ -n "$PROVON_TARBALL" ] || resolve_version

  confirm_install

  log "Installing Provon v${VERSION:-local} to ${PROVON_PREFIX}..."

  run mkdir -p "${PROVON_PREFIX}/bin"

  fetch_tarball
  verify_checksum

  log "Extracting tarball..."
  run tar -xzf "$TARBALL_PATH" -C "$PROVON_PREFIX" --strip-components=1

  install_node
  write_env_file
  install_daemon
  update_path

  log "Installation complete."
  log "Binaries: ${PROVON_PREFIX}/bin"
  log "Config:   ${PROVON_PREFIX}/env"
  log "Data:     ${PROVON_DATA_DIR:-${PROVON_PREFIX}/data}"
  if [ "$PROVON_DAEMON" != "1" ]; then
    log ""
    log "Start manually:"
    log "  source ${PROVON_PREFIX}/env"
    log "  ${PROVON_PREFIX}/bin/provon-server"
  fi
}

main "$@"
