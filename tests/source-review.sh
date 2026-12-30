#!/usr/bin/env bash
# Real Git and Neovim in a disposable checkout, using only the pinned editor runtime.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d /tmp/sf-review-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
export NVIM_APPNAME=nvim-source-first GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_STATE_HOME="$tmp/state"
unset NVIM VIMINIT GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE TMUX TMUX_PANE SOURCE_FIRST_PAIR
mkdir "$tmp/review"
cd "$tmp/review"
git init -q
printf 'base\nkeep\nlast\n' > tracked.txt
printf 'deleted\n' > old.txt
printf 'old copy\n' > recreated.txt
printf 'rename\n' > before.txt
printf 'same pattern\n' > 'a[1].txt'
printf 'untouched\n' > a1.txt
git add .
git -c user.name=test -c user.email=test@example.invalid commit -qm baseline
printf 'index\nkeep\nlast\n' > tracked.txt
git add tracked.txt
git rm -q --cached recreated.txt
printf 'new copy\n' > recreated.txt
printf 'working\nkeep\nlast\n' > tracked.txt
printf 'literal glob\n' > 'a[1].txt'
printf 'other change\n' > a1.txt
git mv before.txt 'after name.txt'
rm old.txt
printf 'new content\n' > 'new %.txt'
printf 'abc\0def' > binary.bin
printf 'original\n' > stamp.txt
printf '\357\273\277unchanged\noriginal\n' > bom.txt
printf 'outside secret\n' > ../outside
ln -s ../outside pointer
python3 -c 'print("many lines\n" * 12000)' > large.txt
git diff --cached --binary > ../index.patch
nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-review.lua"
git diff --cached --binary | cmp ../index.patch -
grep -Fxq 'new disk version' tracked.txt
grep -Fxq 'external' stamp.txt
mkdir ../changes && cd ../changes && git init -q
seq 1 100 > from.txt
printf 'return "before"\n' > alpha.lua
seq 1 60 > beta.txt
git add .
git -c user.name=test -c user.email=test@example.invalid commit -qm baseline
printf 'earlier work\n' > earlier.txt
pair=0123456789abcdef0123456789abcdef
SOURCE_FIRST_PAIR=$pair python3 -B "$root/source-first/turns.py" mark
printf 'return "after"\n' > alpha.lua
sed -e '30s/.*/replacement/' -e '60d' beta.txt > next && mv next beta.txt
git add alpha.lua beta.txt
git -c user.name=test -c user.email=test@example.invalid commit -qm during
printf 'new file\n' > gamma.txt
# The list and preview also work without the pinned plugins.
SF_TURNS="$root/source-first/turns.py" SOURCE_FIRST_PAIR=$pair XDG_DATA_HOME="$tmp/data" nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-changes.lua"
# The editor advanced to disk while beta.txt had a draft. Commit just one further change, then reopen without Pi.
git diff --cached --name-only | grep -Fxq staged.txt
printf 'after reload\n' > alpha.lua
git add -A
git -c user.name=test -c user.email=test@example.invalid commit -qm after
SF_REOPEN=1 XDG_DATA_HOME="$tmp/data" nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-changes.lua"
echo
mkdir ../follow && cd ../follow && git init -q
SF_NVIM="$root/source-first/nvim" nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-follow.lua"
echo
mkdir ../results && cd ../results && git init -q
SF_NVIM="$root/source-first/nvim" nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-results.lua"
echo
cd "$OLDPWD"
echo 'ok: review never changed the index or overwrote external work'
