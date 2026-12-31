#!/usr/bin/env bash
# Integration test for the optional local runtime. No editor or plugin updates.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d /tmp/sf-editor.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
export NVIM_APPNAME=nvim-source-first
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_STATE_HOME="$tmp/state"
export CARGO_NET_OFFLINE=true
unset NVIM VIMINIT TMUX TMUX_PANE SOURCE_FIRST_PAIR SOURCE_FIRST_LEAD
export SF_NVIM="$root/source-first/nvim"
mkdir -p "$tmp/example/src"
cd "$tmp/example"
git init -q
printf '%s\n' '{"compilerOptions":{"strict":true,"noEmit":true},"include":["src/**/*.ts"]}' > tsconfig.json
printf '%s\n' 'export function attempts(method: string): number {' '  return method === "GET" ? 3 : 1;' '}' > src/send.ts
printf '%s\n' 'import { attempts } from "./send";' 'export const limit: string = attempts("POST");' > src/charges.ts
printf '%s\n' 'def attempts(method: str) -> int:' "    return 3 if method == 'GET' else 1" "limit: str = attempts('POST')" > src/send.py
printf '%s\n' 'local function attempts() return 1 end' 'return attempts()' > src/send.lua
nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-editor.lua"
grep -Fq 'limit: string' src/charges.ts
