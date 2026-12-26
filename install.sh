#!/usr/bin/env sh
#
# OutputEase Toolkit installer
#
# Usage:
#   curl -fsSL https://toolkit.outputease.com/install.sh | sh
#   curl -fsSL https://toolkit.outputease.com/install.sh | sh -s -- --version 0.6.2
#
# Bootstraps bun if not already present, then installs @outputease/toolkit
# globally so the `outputease` binary lands on PATH. That binary needs Node.js,
# which this script does not install: without it, nothing is installed.
#
# Supported: macOS, Linux, WSL, Git-Bash on Windows. Native Windows shells
# (cmd.exe, PowerShell) are not supported — use the install matrix in the
# package README instead.

set -eu

PKG="@outputease/toolkit"
VERSION="latest"
# The CLI refuses older Bun (bin/_launcher.cjs MIN_BUN_VERSION).
MIN_BUN="1.3.3"
# 1 once this script has installed Bun, whose folder is not on the PATH of the user's terminal.
BUN_IS_NEW=0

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

# Only that it is there: the command starts on an old one, and `outputease init`
# checks the version that a project needs.
require_node() {
  if ! command -v node >/dev/null 2>&1; then
    err "outputease needs Node.js: its command and the safety hooks in your projects run on it."
    err "Install it from https://nodejs.org, then run this again."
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
  BUN_IS_NEW=1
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

# The file under $HOME that the user's shell reads in a new terminal, or nothing for another shell.
# bash reads one of two: a terminal on a Mac starts a login shell.
startup_file() {
  case "${SHELL:-}" in
    */zsh) say ".zshrc" ;;
    */fish) say ".config/fish/config.fish" ;;
    */bash)
      if [ "$(uname)" = Darwin ]; then say ".bash_profile"; else say ".bashrc"; fi
      ;;
  esac
}

# Bun's installer names its folder in a startup file only when that file is there, and a new Mac has
# no ~/.zshrc. For bash it takes the first of the two that is there, and a terminal may read the other.
say_new_terminal() {
  startup=$(startup_file)
  if [ -n "$startup" ] && grep -Eqs 'BUN_INSTALL|\.bun/bin' "$HOME/$startup"; then
    say "Open a new terminal, so that it finds outputease."
    return 0
  fi
  if [ -n "$startup" ]; then
    say "Add this line to ~/$startup:"
  else
    say "Add this line to your shell's startup file:"
  fi
  say "  export PATH=\"\$HOME/.bun/bin:\$PATH\""
  say "Then open a new terminal, so that it finds outputease."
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
  if [ "$BUN_IS_NEW" = 1 ]; then
    say_new_terminal
  fi
  say "For a new project: go to the folder that will hold it, and run"
  say "  outputease init"
  # An older version, which --version can ask for, does not have this command. `help` then fails,
  # while `outputease workflow --help` would print the general help and succeed.
  if outputease help workflow >/dev/null 2>&1; then
    say "For a project you already have: go into it, and run"
    say "  outputease workflow"
  fi
}

main() {
  require_curl
  require_node
  ensure_bun
  install_toolkit
  verify
}

main
