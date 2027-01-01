#!/usr/bin/env bash
# Source First acceptance: preflight everything, then run every suite offline.
# Usage: bash tests/source-acceptance.sh [--check]   (--check stops after preflight)
# Exit codes: 0 accepted, 1 suite failure, 2 usage or preflight failure.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
suites='jt-tmux.sh source-runtime.sh source-evidence.py source-turns.py source-history.py source-first.sh source-default.py source-editor.sh source-search.sh source-review.sh
  source-pi.py source-look.py source-reader.py source-context.py source-loop.py source-tabs.py source-e2e.py source-open.py source-picker.py source-fleet.py source-agents.py source-logs.py source-worktrees.py source-restore.py source-reload.py source-plan.py source-interview.py'
helpers='source_runtime.py source-first.lua source-editor.lua source-search.lua source-review.lua source-changes.lua source-follow.lua source-results.lua source-history.lua'

check_only=
case "$#:${1:-}" in
  0:) ;;
  1:--check) check_only=1 ;;
  *) echo 'usage: source-acceptance.sh [--check]' >&2; exit 2 ;;
esac

# A short path keeps private tmux and context sockets below the Unix limit.
tmp=$(mktemp -d /tmp/sf-accept.XXXXXX)
tmp=$(cd "$tmp" && pwd -P)
trap 'rm -rf "$tmp" || echo "Could not remove $tmp" >&2' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$tmp/state" "$tmp/cache" "$tmp/config" "$tmp/agent" "$tmp/tmux" "$tmp/tmp"

# Allowlist the environment: no provider keys, live tmux/editor/agent identity or
# Git overrides. HOME and the data directory stay real to find the npm cache,
# language servers and pinned editor runtime. The offline flags are not a sandbox.
data=${XDG_DATA_HOME:-$HOME/.local/share}
mason=${SOURCE_FIRST_MASON_BIN:-$data/nvim/mason/bin}
clean() {
  env -i PATH="$PATH" HOME="$HOME" MISE_DATA_DIR="${MISE_DATA_DIR:-$HOME/.local/share/mise}" SHELL="${SHELL:-/bin/sh}" TERM="${TERM:-xterm-256color}" \
    LANG="${LANG:-en_US.UTF-8}" TMPDIR="$tmp/tmp" TMUX_TMPDIR="$tmp/tmux" \
    XDG_STATE_HOME="$tmp/state" XDG_CACHE_HOME="$tmp/cache" XDG_CONFIG_HOME="$tmp/config" \
    XDG_DATA_HOME="$data" SOURCE_FIRST_MASON_BIN="$mason" PI_CODING_AGENT_DIR="$tmp/agent" \
    PI_OFFLINE=1 npm_config_offline=true CARGO_NET_OFFLINE=true \
    GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=file \
    PYTHONDONTWRITEBYTECODE=1 "$@" </dev/null
}

problems=0
problem() { echo "preflight: $*" >&2; problems=$((problems + 1)); }

for tool in tmux nvim pi git npm node python3 tar rg infocmp cmp awk fzf; do
  command -v "$tool" >/dev/null || problem "missing $tool on PATH"
done
for server in typescript-language-server pyright-langserver lua-language-server; do
  command -v "$server" >/dev/null || [[ -x "$mason/$server" ]] ||
    problem "missing $server on PATH or in $mason"
done
[[ -x "$root/scripts/.local/bin/source-first" ]] || problem 'missing executable scripts/.local/bin/source-first'
for name in $suites $helpers; do
  file="$root/tests/$name"
  if [[ ! -s "$file" || ! -r "$file" ]]; then
    problem "missing or empty tests/$name"
    continue
  fi
  case "$name" in
    *.sh) bash -n "$file" || problem "invalid syntax in tests/$name" ;;
    *.py) clean python3 -c 'import sys; compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec")' "$file" ||
      problem "invalid syntax in tests/$name" ;;
  esac
done

# These checks need the tools above; report the simple omissions first.
if [[ "$problems" -eq 0 ]]; then
  clean python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || problem 'Python 3.9 or newer required'
  clean infocmp tmux-256color >/dev/null 2>&1 || problem 'missing tmux-256color terminfo'
  runtime=$(clean python3 -c 'import hashlib, sys
print("runtime-" + hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest()[:12])' \
    "$root/source-first/nvim/editor-lock.json") || problem 'cannot read the editor lock'
  [[ -f "$data/nvim-source-first/$runtime/manifest.json" ]] ||
    problem 'pinned editor runtime absent; run source-first --setup-editor'
  package=$(clean "$root/source-first/run" cli --check-pi) ||
    problem 'guarded Pi editor missing or outdated; run source-first --setup-pi'
  # The suites install this package into disposable directories.
  (cd "$tmp/tmp" && clean npm pack --silent --ignore-scripts "$package" >/dev/null 2>&1) ||
    problem "$package is not in the npm cache; run npm cache add $package while online"
fi
if [[ "$problems" -ne 0 ]]; then
  echo "NOT ACCEPTED: $problems preflight problem(s); no suites ran" >&2
  exit 2
fi
echo 'ok: preflight'
if [[ -n "$check_only" ]]; then
  echo 'Preflight only; no suites ran'
  exit 0
fi

failed=
cd "$root"
for name in $suites; do
  echo "=== $name"
  runner=python3
  [[ "$name" = *.sh ]] && runner=bash
  if clean "$runner" "tests/$name"; then
    echo "PASS $name"
  else
    echo "FAIL $name (exit $?)" >&2
    failed="$failed $name"
  fi
done
if [[ -n "$failed" ]]; then
  echo "NOT ACCEPTED:$failed" >&2
  exit 1
fi
echo 'ACCEPTED: core suites passed. Optional child trial, login and GUI checks: source-first/MIGRATION.md'
