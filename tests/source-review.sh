#!/usr/bin/env bash
# Real Git and Neovim in a disposable checkout, using only the pinned editor runtime.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d /tmp/sf-review-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
export NVIM_APPNAME=nvim-source-first GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export XDG_CONFIG_HOME="$tmp/config" XDG_CACHE_HOME="$tmp/cache" XDG_STATE_HOME="$tmp/state"
unset NVIM VIMINIT GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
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
mkdir ../follow && cd ../follow && git init -q
SF_NVIM="$root/source-first/nvim" nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-follow.lua"
echo
mkdir ../results && cd ../results && git init -q
SF_NVIM="$root/source-first/nvim" nvim --headless -u "$root/source-first/nvim/init.lua" -l "$root/tests/source-results.lua"
echo
cd "$OLDPWD"
echo 'ok: review never changed the index or overwrote external work'
