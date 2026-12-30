#!/usr/bin/env bash
# Real tmux, Neovim and Pi. Disposable checkout + isolated Pi with no model calls.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
sf="$root/scripts/.local/bin/source-first"
tmp=$(mktemp -d /tmp/source-first.XXXXXX)
tmp=$(cd "$tmp" && pwd -P)
export XDG_STATE_HOME="$tmp/state" XDG_CACHE_HOME="$tmp/cache" XDG_CONFIG_HOME="$tmp/config"
export COLORTERM=truecolor
export XDG_DATA_HOME="$tmp/data" PI_CODING_AGENT_DIR="$tmp/agent" PI_OFFLINE=1
export PI_SESSION_ID=stale PI_INTERCOM_SESSION_ID=stale NVIM=/stale
socket="$XDG_STATE_HOME/source-first/tmux.sock"
mx() { tmux -S "$socket" "$@"; }
stop() {
  if [[ -S "$socket" ]]; then
    mx kill-server 2>/dev/null || true
    for _ in {1..50}; do
      if ! mx list-sessions >/dev/null 2>&1; then return; fi
      sleep .05
    done
    return 1
  fi
}
trap 'stop; rm -rf "$tmp"' EXIT
wait_for() {
  local pane=$1 text=$2
  for _ in {1..150}; do
    if mx capture-pane -pt "$pane" | grep -F "$text" >/dev/null; then return; fi
    sleep .05
  done
  echo "Pane $pane didn't display: $text" >&2
  mx capture-pane -pt "$pane" >&2
  return 1
}

one="$tmp/one/same #{session_name}.v1"
two="$tmp/two/same #{session_name}.v1"
mkdir -p "$one/sub" "$two" "$PI_CODING_AGENT_DIR"
git init -q "$one"
git init -q "$two"
ln -s "$one" "$tmp/project-link"

"$sf" --doctor
[[ ! -e "$socket" ]]
if "$sf" --detach "$tmp/missing" 2>/dev/null; then exit 1; fi
[[ ! -e "$socket" ]]
# A launch from a Git hook must not inherit another checkout's identity.
first=$(SOURCE_FIRST_NATIVE_PI=1 GIT_DIR="$two/.git" GIT_WORK_TREE="$two" GIT_INDEX_FILE="$two/.git/index" \
  "$sf" --detach "$one/sub")
[[ "$first" = "$(LC_ALL=C "$sf" --detach "$tmp/project-link")" ]]
[[ "$(mx list-panes -a -F '#{pane_id}' | wc -l)" -eq 2 ]]
[[ "$(mx show-options -gv prefix)" = C-s ]]
[[ "$(mx show-options -sv extended-keys-format)" = csi-u ]]
[[ "$(mx show-options -gv status-position)" = top ]]
for key in SOURCE_FIRST_NATIVE_PI GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE NVIM PI_SESSION_ID PI_INTERCOM_SESSION_ID; do
  if mx show-environment -g "$key" >/dev/null 2>&1; then exit 1; fi
done
source_pane=$(mx display-message -p -t "=$first:main.1" '#{pane_id}')
agent_pane=$(mx display-message -p -t "=$first:main.2" '#{pane_id}')
[[ "$(mx display-message -p -t "$source_pane" '#{pane_active}')" = 1 ]]
[[ "$(mx display-message -p -t "$source_pane" '#{pane_width}')" = 102 ]]
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_width}')" = 57 ]]
[[ "$(mx display-message -p -t "$source_pane" '#{pane_current_path}')" = "$one" ]]
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_current_path}')" = "$one" ]]
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_start_command}')" = *"--session-dir $XDG_STATE_HOME/source-first/pi/$first "* ]]
wait_for "$source_pane" 'FILES'
wait_for "$agent_pane" 'ctrl+o'
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_start_command}')" = *"--use-theme source-first-mocha" ]]
# Verify theme loading in both real TUIs, not just the presence of the JSON file.
mx capture-pane -pet "$source_pane" | grep -F '48;2;203;166;247m' >/dev/null
mx capture-pane -pet "$agent_pane" | grep -F '38;2;155;161;186m' >/dev/null
bar() { mx display-message -p -t "=$first:main" '#{T:status-right}'; }
[[ "$(bar)" = *'Ctrl-HJKL move  Ctrl-E projects  Ctrl-S | - o open  t task  f fleet  m zoom'*SOURCE* ]]
mx select-pane -t "$agent_pane"
[[ "$(bar)" = *'> PI'* ]]
mx resize-window -t "$agent_pane" -x 100 -y 36
[[ "$(bar)" = *'Ctrl-HJKL move  Ctrl-S | open  m zoom'* && "$(bar)" != *'Ctrl-E projects'* ]]
mx resize-pane -Z -t "$agent_pane"
[[ "$(bar)" = *ZOOM* ]]
mx resize-pane -Z -t "$agent_pane"
mx resize-window -t "$agent_pane" -x 80 -y 30
[[ "$(bar)" = *'> PI'* && "$(bar)" != *Ctrl-S* && "$(bar)" != *'Ctrl-HJKL'* && "$(bar)" != *'Ctrl-E projects'* ]]
mx resize-window -t "$agent_pane" -x 160 -y 46
mx select-pane -t "$source_pane"
echo 'ok: shared palette, focus, zoom and compact status at 80/100/160 columns'
echo 'ok: first launch, native apps, isolation and idempotent checkout selection'

# A second checkout may have the same basename; never reuse its Pi or editor.
second=$(GIT_DIR="$one/.git" GIT_WORK_TREE="$one" "$sf" --detach "$two")
[[ "$first" != "$second" ]]
[[ "$(mx list-panes -a -F '#{pane_id}' | wc -l)" -eq 4 ]]
[[ "$(mx display-message -p -t "=$second:main.2" '#{pane_current_path}')" = "$two" ]]
[[ "$(mx display-message -p -t "=$second:main.2" '#{pane_start_command}')" = *"/pi/$second "* ]]
[[ "$(mx display-message -p -t "=$first:main.2" '#{pane_id}')" = "$agent_pane" ]]
echo 'ok: distinct same-name projects and literal tmux format characters'

# Reject an unborn HEAD and unsafe selectors before provisioning a writer.
if "$sf" --detach --task retry "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'checkout with a commit' "$tmp/error"
if "$sf" --detach --task ../outside "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'lowercase' "$tmp/error"
printf 'committed\n' > "$one/code"
git -C "$one" add code
git -C "$one" -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm base
printf 'dirty\n' > "$one/code"
task=$("$sf" --detach --task retry "$one")
[[ "$task" = "$first:retry" ]]
work="$XDG_STATE_HOME/source-first/worktrees/$first/retry"
grep -Fxq committed "$work/code"
grep -Fxq dirty "$one/code"
[[ "$(mx display-message -p -t "=$first:" '#{window_name}')" = main ]]
wid=$(mx display-message -p -t "=$first:=retry" '#{window_id}')
[[ "$(mx display-message -p -t "$wid.1" '#{pane_current_path}')" = "$work" ]]
[[ "$(mx display-message -p -t "$wid.2" '#{pane_current_path}')" = "$work" ]]
[[ "$(mx display-message -p -t "$wid.2" '#{pane_start_command}')" = *"/pi/$first.retry "* ]]
mx move-window -d -s "$wid" -t "=$first:7"
[[ "$("$sf" --detach "$work")" = "$task" ]]
[[ "$("$sf" --detach --task retry "$one")" = "$task" ]]
[[ "$(mx display-message -p -t "=$first:7" '#{window_id}')" = "$wid" ]]
[[ "$(mx list-panes -a -F '#{pane_id}' | wc -l)" -eq 6 ]]
echo 'ok: committed baseline, dirty original, independent task, stable reuse after renumbering'

# A stale or moved branch must not be reset or replaced. A closed task can
# reopen its verified worktree without dropping changes.
printf 'unsaved on disk\n' > "$work/code"
git -C "$work" branch -m changed
if "$sf" --detach --task retry "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'inspect before resuming' "$tmp/error"
git -C "$work" branch -m "sf/${first##*-}/retry"
mx kill-window -t "$wid"
[[ "$("$sf" --detach --task retry "$one")" = "$task" ]]
grep -Fxq 'unsaved on disk' "$work/code"
mkdir -p "$XDG_STATE_HOME/source-first/worktrees/$first/foreign"
if "$sf" --detach --task foreign "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'not a registered worktree' "$tmp/error"
echo 'ok: branch drift, foreign directory refusal and non-destructive task recovery'

# Deterministic picker candidates. Do not consult the user's zoxide database.
mkdir -p "$tmp/bin" "$tmp/third/nested"
git init -q "$tmp/third"
printf '%s\n' '#!/bin/sh' 'printf "%s\\n" "$THIRD/nested" "$THIRD" "$THIRD/missing"' > "$tmp/bin/zoxide"
printf '%s\n' '#!/bin/sh' 'exit 130' > "$tmp/bin/fzf"
chmod +x "$tmp/bin/"*
cancelled=$(PATH="$tmp/bin:$PATH" THIRD="$tmp/third" "$sf" --detach --pick)
[[ -z "$cancelled" ]]
[[ "$(mx list-sessions | wc -l)" -eq 2 ]]
printf '%s\n' '#!/usr/bin/env python3' 'import os, sys' \
  'rows = sys.stdin.read().split("\0")' \
  'row = next(row for row in rows if os.environ["THIRD"] in row)' \
  'sys.stdout.write("\0" + row.split("\t", 1)[0] + "\0")' > "$tmp/bin/fzf"
third=$(PATH="$tmp/bin:$PATH" THIRD="$tmp/third" "$sf" --detach --pick)
[[ "$(mx display-message -p -t "=$third:main" '#{session_path}')" = "$tmp/third" ]]
echo 'ok: picker cancellation, missing directories and deduplicated Git roots'

# Exit and respawn only the test editor. Do not type anything into Pi.
mx send-keys -t "$source_pane" ':qa' Enter
wait_for "$source_pane" 'Ctrl-S r restarts this pane.'
mx respawn-pane -t "$source_pane"
wait_for "$source_pane" 'FILES'
[[ "$(mx display-message -p -t "$source_pane" '#{pane_current_path}')" = "$one" ]]
stop
[[ "$first" = "$("$sf" --detach "$one")" ]]
stop
mx -f /dev/null new-session -d -s foreign sleep 60
if "$sf" --detach "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'incompatible server' "$tmp/error"
[[ "$(mx list-sessions -F '#{session_name}')" = foreign ]]
stop
echo 'ok: exited pane recovery, server restart and unrelated server refusal'

cd "$tmp"
unset NVIM
NVIM_APPNAME=nvim-source-first nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-first.lua"
