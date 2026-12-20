#!/usr/bin/env bash
# Install LoopClaw from this checkout (B-374, OC-30): install and build the app and its workspace
# dependencies, then write the `loopclaw` launcher into ${LOOPCLAW_BIN_DIR:-~/.local/bin}.
# Running it again rebuilds and rewrites the same launcher.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$APP_DIR/../.." && pwd)"
BIN_DIR="${LOOPCLAW_BIN_DIR:-$HOME/.local/bin}"

fail() {
  echo "loopclaw install: $*" >&2
  exit 1
}

NODE_REQUIREMENT="node 22.19.0 or 24.11.0 and later"

# Every check runs before anything is written.
command -v git >/dev/null 2>&1 || fail "git is required"

# 0 when `node` on PATH satisfies the engines range of package.json; sets node_version.
supported_node() {
  command -v node >/dev/null 2>&1 || { node_version=""; return 1; }
  node_version="$(node -p 'process.versions.node')"
  [[ "$node_version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || fail "cannot determine supported node version (found $node_version)"
  local major="${BASH_REMATCH[1]}" minor="${BASH_REMATCH[2]}"
  (( (major == 22 && minor >= 19) || (major == 24 && minor >= 11) || major >= 25 ))
}

# OC-133: with no supported node, install the official Linux release pinned in node-release.sha256
# (lines copied from https://nodejs.org/dist/v<version>/SHASUMS256.txt) under
# ${XDG_DATA_HOME:-~/.local/share}/loopclaw/node. The tarball is checked against the pin before it
# is extracted; a mismatch installs nothing. LOOPCLAW_INSTALL_NODE=no refuses instead.
NODE_PINS="$APP_DIR/node-release.sha256"
NODE_DIST="https://nodejs.org/dist"
MANAGED_NODE=""

install_node() {
  local found="${node_version:+ (found $node_version)}"
  [[ "${LOOPCLAW_INSTALL_NODE:-yes}" != no ]] || fail "$NODE_REQUIREMENT is required$found"
  command -v uname >/dev/null 2>&1 || fail "uname is required to install Node"
  local os machine arch
  os="$(uname -s)"
  machine="$(uname -m)"
  [[ "$os" == Linux ]] || fail "installs Node on Linux only (this is $os); install $NODE_REQUIREMENT yourself"
  case "$machine" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "no official Node build is pinned for $machine; install $NODE_REQUIREMENT yourself" ;;
  esac
  [[ -f "$NODE_PINS" ]] || fail "$NODE_PINS is missing; it pins the Node release to install"
  local sum="" file="" version="" pinned_sum pinned_file
  while read -r pinned_sum pinned_file; do
    if [[ "$pinned_file" =~ ^node-v([0-9]+\.[0-9]+\.[0-9]+)-linux-$arch\.tar\.gz$ ]]; then
      sum="$pinned_sum" file="$pinned_file" version="${BASH_REMATCH[1]}"
    fi
  done <"$NODE_PINS"
  [[ -n "$file" ]] || fail "$NODE_PINS pins no linux-$arch tarball"
  local tool
  for tool in curl tar sha256sum mktemp; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is required to install Node"
  done

  local node_root="${XDG_DATA_HOME:-$HOME/.local/share}/loopclaw/node"
  local home="$node_root/node-v$version-linux-$arch"
  if [[ ! -x "$home/bin/node" ]]; then
    mkdir -p "$node_root"
    local staging
    staging="$(mktemp -d "$node_root/.staging.XXXXXX")"
    # shellcheck disable=SC2064 # the path is fixed now, on purpose
    trap "rm -rf '$staging'" EXIT
    curl -fsSL --proto '=https' --tlsv1.2 -o "$staging/$file" "$NODE_DIST/v$version/$file"
    if ! (cd "$staging" && printf '%s  %s\n' "$sum" "$file" | sha256sum -c --status -); then
      rm -rf "$staging"
      fail "$file does not match its pinned SHA-256 $sum; nothing was installed"
    fi
    tar -xzf "$staging/$file" -C "$staging"
    # The official builds need glibc; on a musl system the binary does not start, so it is tried here.
    if ! "$staging/node-v$version-linux-$arch/bin/node" --version >/dev/null 2>&1; then
      rm -rf "$staging"
      fail "Node $version for linux-$arch does not run on this system (the official builds need glibc); nothing was installed; install $NODE_REQUIREMENT yourself"
    fi
    mv "$staging/node-v$version-linux-$arch" "$home"
    rm -rf "$staging"
    trap - EXIT
    echo "loopclaw install: installed Node $version in $home"
  fi
  export PATH="$home/bin:$PATH"
  MANAGED_NODE="$home/bin/node"
  supported_node || fail "the installed Node at $MANAGED_NODE does not run as $NODE_REQUIREMENT (found ${node_version:-nothing})"
}

supported_node || install_node

# A bare `corepack enable` writes into Node's global bin, which a non-root user cannot write; the
# shim goes into a directory this user owns, on PATH for the rest of the script, since the build
# script spawns a bare `pnpm`. The launcher runs only `node`, so the shim need not stay on PATH.
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if ! command -v pnpm >/dev/null 2>&1; then
  command -v corepack >/dev/null 2>&1 || fail "pnpm, or corepack to provide it, is required"
  SHIM_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/loopclaw/bin"
  mkdir -p "$SHIM_DIR"
  corepack enable --install-directory "$SHIM_DIR" pnpm
  export PATH="$SHIM_DIR:$PATH"
fi

cd "$ROOT"
pnpm install --frozen-lockfile --filter 'loopclaw...'
node .github/actions/live-model/live-model-build.mjs loopclaw
chmod +x "$APP_DIR/dist/cli.js"

mkdir -p "$BIN_DIR"
temporary="$BIN_DIR/.loopclaw.$$.tmp"
# A Node this script installed is not on the user's PATH, so the launcher names it.
if [[ -n "$MANAGED_NODE" ]]; then
  printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$MANAGED_NODE" "$APP_DIR/dist/cli.js" >"$temporary"
else
  printf '#!/bin/sh\nexec node "%s" "$@"\n' "$APP_DIR/dist/cli.js" >"$temporary"
fi
chmod 0755 "$temporary"
mv -f "$temporary" "$BIN_DIR/loopclaw"

# Last, so a failed install never leaves it current: `loopclaw update` re-runs an install whose
# marker names an older commit than HEAD.
git -C "$ROOT" rev-parse HEAD >"$APP_DIR/dist/.installed-commit"

echo "loopclaw install: installed $BIN_DIR/loopclaw"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "loopclaw install: $BIN_DIR is not on PATH; add it to run loopclaw by name" ;;
esac
