#!/usr/bin/env bash
# The IDE must boot independently of a project's tools, dotenv and JS loader.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
pin=$(awk -F'"' '/^bun = / {print $2}' "$root/source-first/mise.toml")
mise=${MISE_DATA_DIR:-"$HOME/.local/share/mise"}
tmp=$(mktemp -d /tmp/sf-runtime.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
tmp=$(cd "$tmp" && pwd -P)
project="$tmp/new checkout"
mkdir -p "$tmp/bin" "$tmp/home" "$tmp/data" "$project"
ln -s "$root/scripts/.local/bin/source-first" "$tmp/command"
ln -s ../command "$tmp/bin/source-first"

# Any use of a project interpreter, mise hook or package installer leaves evidence.
for tool in bun mise python python3 npm; do
  printf '#!/bin/sh\necho %s >> "$HOME/invoked"\nexit 41\n' "$tool" > "$tmp/bin/$tool"
  chmod +x "$tmp/bin/$tool"
done
for tool in nvim pi; do
  printf '#!/bin/sh\necho "fixture %s"\n' "$tool" > "$tmp/bin/$tool"
  chmod +x "$tmp/bin/$tool"
done
cd "$project"
printf 'XDG_STATE_HOME=%s\n' "$tmp/wrong" > .env
printf 'preload = ["./trap.ts"]\n' > bunfig.toml
printf 'throw new Error("project preload ran");\n' > trap.ts
printf '{invalid' > tsconfig.json
printf '[tools]\nbun = "0.0.0"\n' > mise.toml
git init -q
clean() {
  env -i HOME="$tmp/home" PATH="$tmp/bin:$PATH" MISE_DATA_DIR="$mise" \
    XDG_DATA_HOME="$tmp/data" XDG_STATE_HOME="$tmp/state" XDG_CONFIG_HOME="$tmp/config" \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null BUN_OPTIONS="--preload=$project/trap.ts" \
    LANG="${LANG:-en_US.UTF-8}" "$@" </dev/null
}
doctor=$(clean source-first --doctor)
grep -Fq "bun: $pin (" <<<"$doctor"
grep -Fq "profile: $root/source-first" <<<"$doctor"
grep -Fq "socket: $tmp/state/source-first/tmux.sock" <<<"$doctor"
test "$(clean source-first --fleet)" = 'No live Source First tasks.'
test ! -e "$tmp/state"
test ! -e "$tmp/wrong"

# Headless startup via launcher's absolute path does not need mise or Bun on PATH.
clean PATH=/usr/bin:/bin "$root/scripts/.local/bin/source-first" --help | grep -Fq 'Usage: source-first'
if clean MISE_DATA_DIR="$tmp/empty" source-first --help >"$tmp/out" 2>&1; then exit 1; fi
grep -Fq "mise install bun@$pin" "$tmp/out"

# Resolve the invoking checkout again after loading the trusted profile.
pair=0123456789abcdef0123456789abcdef
clean SOURCE_FIRST_PAIR="$pair" "$root/source-first/run" turns mark
printf 'changed\n' > 'file #1'
test "$(clean SOURCE_FIRST_PAIR="$pair" "$root/source-first/run" turns count)" = 1
test ! -e "$tmp/home/invoked"
echo 'PASS: pinned Bun via relative symlinks, GUI PATH, clean environment, no auto-install, original cwd'
