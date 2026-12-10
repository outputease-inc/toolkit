#!/usr/bin/env sh
#
# OutputEase Toolkit installer
#
# Usage:
#   curl -fsSL https://toolkit.outputease.com/install.sh | sh
#   curl -fsSL https://toolkit.outputease.com/install.sh | sh -s -- --version 0.2.0
#
# Bootstraps bun if not already present, then installs @outputease/toolkit
# globally so the `outputease` binary lands on PATH.
#
# Supported: macOS, Linux, WSL, Git-Bash on Windows. Native Windows shells
# (cmd.exe, PowerShell) are not supported — use the install matrix in the
# package README instead.

set -eu

PKG="@outputease/toolkit"
VERSION="latest"
# The CLI refuses older Bun (bin/_launcher.cjs MIN_BUN_VERSION).
MIN_BUN="1.3.3"

# Argument parsing: --version <x.y.z>
while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#*=}"
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

say() {
  printf "%s\n" "$*"
}

err() {
  printf "error: %s\n" "$*" >&2
}

require_curl() {
  if ! command -v curl >/dev/null 2>&1; then
    err "curl is required but not found on PATH"
    exit 1
  fi
}

# Succeeds when version $1 is $MIN_BUN or later, comparing major.minor.patch numerically.
bun_meets_min() {
  [ -n "$1" ] || return 1
  printf '%s\n' "$1" | awk -v min="$MIN_BUN" '
    NR == 1 {
      split($0, v, "[.+-]")
      split(min, m, ".")
      for (i = 1; i <= 3; i++) {
        if (v[i] !~ /^[0-9]+$/) exit 1
        if (v[i] + 0 > m[i] + 0) exit 0
        if (v[i] + 0 < m[i] + 0) exit 1
      }
      exit 0
    }'
}

ensure_bun() {
  if command -v bun >/dev/null 2>&1; then
    bun_path=$(command -v bun)
    bun_version=$("$bun_path" --version 2>/dev/null || true)
    if bun_meets_min "$bun_version"; then
      say "✓ bun already installed ($bun_version)"
      return 0
    fi
    say "› bun ${bun_version:-of unknown version} at $bun_path is older than $MIN_BUN; running $bun_path upgrade"
    "$bun_path" upgrade || true
    bun_version=$("$bun_path" --version 2>/dev/null || true)
    if bun_meets_min "$bun_version"; then
      say "✓ bun upgraded ($bun_version)"
      return 0
    fi
    err "outputease needs Bun $MIN_BUN or later and found ${bun_version:-an unreadable version} at $bun_path."
    err "Upgrade or reinstall that Bun (https://bun.sh), then re-run this installer."
    exit 1
  fi
  say "› bun not found; installing from https://bun.sh/install"
  curl -fsSL https://bun.sh/install | bash
  # Bun installs to $HOME/.bun/bin; add to PATH for this shell
  if [ -d "$HOME/.bun/bin" ]; then
    export PATH="$HOME/.bun/bin:$PATH"
  fi
  if ! command -v bun >/dev/null 2>&1; then
    err "bun install completed but 'bun' not on PATH. Open a new shell and re-run:"
    err "  bun add -g $PKG"
    exit 1
  fi
  say "✓ bun installed ($(bun --version))"
}

install_toolkit() {
  if [ "$VERSION" = "latest" ]; then
    say "› installing $PKG@latest globally"
    bun add -g "$PKG"
  else
    say "› installing $PKG@$VERSION globally"
    bun add -g "$PKG@$VERSION"
  fi
}

verify() {
  if ! command -v outputease >/dev/null 2>&1; then
    err "Install completed but 'outputease' not on PATH."
    err "Bun's global bin directory is usually at \$HOME/.bun/bin — make sure it's exported."
    err "  Add to your shell profile: export PATH=\"\$HOME/.bun/bin:\$PATH\""
    exit 1
  fi
  # Its stderr passes through: when the CLI cannot start, its own error says why.
  if ! installed_version=$(outputease --version); then
    err "'outputease --version' failed; see the error above."
    exit 1
  fi
  say ""
  say "✓ OutputEase Toolkit installed ($installed_version)"
  say ""
  say "Next: cd to your project directory, then run"
  say "  outputease init"
}

main() {
  require_curl
  ensure_bun
  install_toolkit
  verify
}

main
