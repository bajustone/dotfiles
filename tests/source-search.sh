#!/usr/bin/env bash
# File and text search in the pinned Telescope: one frame, real results, small and large screens.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d /tmp/sf-search.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
export NVIM_APPNAME=nvim-source-first
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_STATE_HOME="$tmp/state"
unset NVIM VIMINIT TMUX SOURCE_FIRST_PAIR
mkdir -p "$tmp/example/src/http" "$tmp/example/docs"
cd "$tmp/example"
git init -q
printf '%s\n' '// Retries are bounded.' 'export function send(method: string) {' \
  '  const attempts = method === "GET" ? 3 : 1;' '  return attempts;' '}' > src/http/send.ts
printf '%s\n' 'import { send } from "./http/send";' 'send("POST");' > src/charges.ts
{ printf 'long line %.0s' {1..40}; echo 'then attempts at last'; } > docs/a-document-with-a-very-long-name-that-cannot-fit-beside-its-text.md
for i in $(seq 1 1200); do echo "repeated $i"; done > docs/many.txt
# Not -l: it never sets up a screen, and this test resizes one.
SF_TEST="$root/tests/source-search.lua" nvim --headless -u "$root/source-first/nvim/init.lua" \
  -c 'lua local ok, err = pcall(dofile, vim.env.SF_TEST); if not ok then io.stderr:write(err .. "\n"); vim.cmd("cquit") end' 2>&1 | tee "$tmp/log"
grep -Fq 'ok: buffer switch' "$tmp/log"
