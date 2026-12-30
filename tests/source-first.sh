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
# macOS bash 3.2 does not stop on a failed [[ ]], even with set -e.
die() { echo "source-first.sh:$1: assertion failed" >&2; exit 1; }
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
[[ ! -e "$socket" ]] || die $LINENO
if "$sf" --detach "$tmp/missing" 2>/dev/null; then exit 1; fi
[[ ! -e "$socket" ]] || die $LINENO
# A launch from a Git hook must not inherit another checkout's identity.
first=$(SOURCE_FIRST_NATIVE_PI=1 GIT_DIR="$two/.git" GIT_WORK_TREE="$two" GIT_INDEX_FILE="$two/.git/index" \
  "$sf" --detach "$one/sub")
[[ "$first" = "$(LC_ALL=C "$sf" --detach "$tmp/project-link")" ]] || die $LINENO
[[ "$(mx list-panes -a -F '#{pane_id}' | wc -l)" -eq 2 ]] || die $LINENO
[[ "$(mx show-options -gv prefix)" = C-s ]] || die $LINENO
[[ "$(mx show-options -sv extended-keys-format)" = csi-u ]] || die $LINENO
[[ "$(mx show-options -gv status-position)" = top ]] || die $LINENO
for key in SOURCE_FIRST_NATIVE_PI GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE NVIM PI_SESSION_ID PI_INTERCOM_SESSION_ID; do
  if mx show-environment -g "$key" >/dev/null 2>&1; then exit 1; fi
done
source_pane=$(mx display-message -p -t "=$first:main.1" '#{pane_id}')
agent_pane=$(mx display-message -p -t "=$first:main.2" '#{pane_id}')
[[ "$(mx display-message -p -t "$source_pane" '#{pane_active}')" = 1 ]] || die $LINENO
[[ "$(mx display-message -p -t "$source_pane" '#{pane_width}')" = 102 ]] || die $LINENO
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_width}')" = 57 ]] || die $LINENO
[[ "$(mx display-message -p -t "$source_pane" '#{pane_current_path}')" = "$one" ]] || die $LINENO
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_current_path}')" = "$one" ]] || die $LINENO
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_start_command}')" = *"--session-dir $XDG_STATE_HOME/source-first/pi/$first "* ]] || die $LINENO
wait_for "$source_pane" 'FILES'
wait_for "$agent_pane" 'ctrl+o'
[[ "$(mx display-message -p -t "$agent_pane" '#{pane_start_command}')" = *"--use-theme source-first-mocha" ]] || die $LINENO
# Verify theme loading in both real TUIs, not just the presence of the JSON file.
mx capture-pane -pet "$source_pane" | grep -F '48;2;203;166;247m' >/dev/null
mx capture-pane -pet "$agent_pane" | grep -F '38;2;155;161;186m' >/dev/null
bar() { mx display-message -p -t "${2:-=$first:main}" "#{T:status-$1}"; }
heading() { mx display-message -p -t "$1" '#{T:pane-border-format}'; }
[[ "$(bar right)" = *'Ctrl-E projects   Ctrl-S | open'* ]] || die $LINENO
[[ "$(bar right)" != *SOURCE* && "$(bar right)" != *'Ctrl-HJKL'* ]] || die $LINENO
# One project of this name is open, so its checkout fingerprint stays out of the bar.
[[ "$(bar left)" = *'▾ '* && "$(bar left)" != *"${first: -4}"* ]] || die $LINENO
[[ "$(heading "$source_pane")" = *'#cba6f7]Source'* && "$(heading "$agent_pane")" = *'π pi:main'* ]] || die $LINENO
mx select-pane -t "$agent_pane"
[[ "$(heading "$source_pane")" = *'#a6adc8]Source'* && "$(heading "$agent_pane")" = *'fill=#29253c'* ]] || die $LINENO
# Pi's own row replaces the engine in the border only while it is shown.
token="fixture:$(mx display-message -p -t "$agent_pane" '#{pane_pid}')"
mx set-option -p -t "$agent_pane" @sf-context "$token" ';' set-option -p -t "$agent_pane" @sf-owner "$token" ';' \
  set-option -p -F -t "$agent_pane" @sf-pid '#{pane_pid}' ';' set-option -p -F -t "$agent_pane" @sf-window '#{window_id}' ';' \
  set-option -p -t "$agent_pane" @sf-state working ';' set-option -p -t "$agent_pane" @sf-model fixture-model
[[ "$(heading "$agent_pane")" = *'#f9e2af]working'* ]] || die $LINENO
mx set-option -p -t "$agent_pane" @sf-meta 1  # left by an earlier process
[[ "$(heading "$agent_pane")" = *fixture-model* && "$(heading "$agent_pane")" != *'m zoom'* ]] || die $LINENO
mx set-option -p -t "$agent_pane" @sf-meta "$(mx display-message -p -t "$agent_pane" '#{pane_pid}')"
[[ "$(heading "$agent_pane")" != *fixture-model* && "$(heading "$agent_pane")" = *'Ctrl-S m zoom'* ]] || die $LINENO
# A previous process's telemetry is never shown.
mx set-option -p -t "$agent_pane" @sf-owner stale
[[ "$(heading "$agent_pane")" != *working* ]] || die $LINENO
for option in context owner pid window state model meta; do mx set-option -pu -t "$agent_pane" "@sf-$option"; done
mx resize-window -t "$agent_pane" -x 100 -y 36
[[ "$(bar right)" = *'Ctrl-S | open'* && "$(bar right)" != *'Ctrl-E projects'* ]] || die $LINENO
mx resize-pane -Z -t "$agent_pane"
[[ "$(bar right)" = *'m restore'*ZOOM* ]] || die $LINENO
mx resize-pane -Z -t "$agent_pane"
mx resize-window -t "$agent_pane" -x 80 -y 30
[[ "$(bar right)" != *Ctrl-* ]] || die $LINENO
mx resize-window -t "$agent_pane" -x 160 -y 46
mx select-pane -t "$source_pane"
echo 'ok: shared palette, focus, zoom and compact status at 80/100/160 columns'
echo 'ok: first launch, native apps, isolation and idempotent checkout selection'

# A second checkout may have the same basename; never reuse its Pi or editor.
second=$(GIT_DIR="$one/.git" GIT_WORK_TREE="$one" "$sf" --detach "$two")
[[ "$first" != "$second" ]] || die $LINENO
# Now the shared name alone would be ambiguous.
[[ "$(bar left)" = *"${first: -4}"* && "$(bar left "=$second:main")" = *"${second: -4}"* ]] || die $LINENO
[[ "$(mx list-panes -a -F '#{pane_id}' | wc -l)" -eq 4 ]] || die $LINENO
[[ "$(mx display-message -p -t "=$second:main.2" '#{pane_current_path}')" = "$two" ]] || die $LINENO
[[ "$(mx display-message -p -t "=$second:main.2" '#{pane_start_command}')" = *"/pi/$second "* ]] || die $LINENO
[[ "$(mx display-message -p -t "=$first:main.2" '#{pane_id}')" = "$agent_pane" ]] || die $LINENO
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
[[ "$task" = "$first:retry" ]] || die $LINENO
work="$XDG_STATE_HOME/source-first/worktrees/$first/retry"
grep -Fxq committed "$work/code"
grep -Fxq dirty "$one/code"
[[ "$(mx display-message -p -t "=$first:" '#{window_name}')" = main ]] || die $LINENO
wid=$(mx display-message -p -t "=$first:=retry" '#{window_id}')
[[ "$(mx display-message -p -t "$wid.1" '#{pane_current_path}')" = "$work" ]] || die $LINENO
[[ "$(mx display-message -p -t "$wid.2" '#{pane_current_path}')" = "$work" ]] || die $LINENO
[[ "$(mx display-message -p -t "$wid.2" '#{pane_start_command}')" = *"/pi/$first.retry "* ]] || die $LINENO
mx move-window -d -s "$wid" -t "=$first:7"
[[ "$("$sf" --detach "$work")" = "$task" ]] || die $LINENO
[[ "$("$sf" --detach --task retry "$one")" = "$task" ]] || die $LINENO
[[ "$(mx display-message -p -t "=$first:7" '#{window_id}')" = "$wid" ]] || die $LINENO
[[ "$(mx list-panes -a -F '#{pane_id}' | wc -l)" -eq 6 ]] || die $LINENO
echo 'ok: committed baseline, dirty original, independent task, stable reuse after renumbering'

# A stale or moved branch must not be reset or replaced. A closed task can
# reopen its verified worktree without dropping changes.
printf 'unsaved on disk\n' > "$work/code"
git -C "$work" branch -m changed
if "$sf" --detach --task retry "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'inspect before resuming' "$tmp/error"
git -C "$work" branch -m "sf/${first##*-}/retry"
mx kill-window -t "$wid"
[[ "$("$sf" --detach --task retry "$one")" = "$task" ]] || die $LINENO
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
[[ -z "$cancelled" ]] || die $LINENO
[[ "$(mx list-sessions | wc -l)" -eq 2 ]] || die $LINENO
printf '%s\n' '#!/usr/bin/env python3' 'import os, sys' \
  'rows = sys.stdin.read().split("\0")' \
  'row = next(row for row in rows if os.environ["THIRD"] in row)' \
  'sys.stdout.write("\0" + row.split("\t", 1)[0] + "\0")' > "$tmp/bin/fzf"
third=$(PATH="$tmp/bin:$PATH" THIRD="$tmp/third" "$sf" --detach --pick)
[[ "$(mx display-message -p -t "=$third:main" '#{session_path}')" = "$tmp/third" ]] || die $LINENO
[[ "$(bar left "=$third:main")" != *"${third: -4}"* ]] || die $LINENO
echo 'ok: picker cancellation, missing directories and deduplicated Git roots'

# Exit and respawn only the test editor. Do not type anything into Pi.
mx send-keys -t "$source_pane" ':qa' Enter
wait_for "$source_pane" 'Ctrl-S r restarts this pane.'
mx respawn-pane -t "$source_pane"
wait_for "$source_pane" 'FILES'
[[ "$(mx display-message -p -t "$source_pane" '#{pane_current_path}')" = "$one" ]] || die $LINENO
stop
[[ "$first" = "$("$sf" --detach "$one")" ]] || die $LINENO
stop
mx -f /dev/null new-session -d -s foreign sleep 60
if "$sf" --detach "$one" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'incompatible server' "$tmp/error"
[[ "$(mx list-sessions -F '#{session_name}')" = foreign ]] || die $LINENO
stop
echo 'ok: exited pane recovery, server restart and unrelated server refusal'

cd "$tmp"
unset NVIM
NVIM_APPNAME=nvim-source-first nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-first.lua"
