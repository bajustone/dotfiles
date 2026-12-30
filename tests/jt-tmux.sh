#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bin="$tmp/bin"
mkdir -p "$bin" "$tmp/one/same name.v1" "$tmp/two/same name.v1"
log="$tmp/tmux.log"
query_log="$tmp/zoxide.log"

cat >"$bin/zoxide" <<'MOCK'
#!/usr/bin/env bash
printf '<%s>\n' "$@" >> "$QUERY_LOG"
if [ "${Z_MODE:-query}" = list ]; then
  printf '%s\n' "$SELECT_PATH"
else
  printf '%s\n' "$RESULT_PATH"
fi
MOCK
cat >"$bin/fzf" <<'MOCK'
#!/usr/bin/env bash
cat >/dev/null
printf '%s\n' "$SELECT_PATH"
MOCK
cat >"$bin/tmux" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TMUX_LOG"
if [ "$1" = has-session ]; then
  [ "${SESSION_EXISTS:-0}" = 1 ]
fi
MOCK
chmod +x "$bin"/*
unset TMUX SESSION_EXISTS
export PATH="$bin:$PATH" TMUX_LOG="$log" QUERY_LOG="$query_log"

path1="$tmp/one/same name.v1"
path2="$tmp/two/same name.v1"
path1=$(cd -P "$path1" && pwd -P)
path2=$(cd -P "$path2" && pwd -P)
RESULT_PATH="$path1" bash "$root/scripts/.local/bin/jt" 'two words' 'query*'
grep -Fqx '<two words>' "$query_log"
grep -Fqx '<query*>' "$query_log"
name1=$(awk '/new-session/ { for (i=1;i<=NF;i++) if ($i == "-s") print $(i+1) }' "$log")
grep -Fqx "new-session -s $name1 -c $path1" "$log"
[[ "$name1" == same-name-v1-* ]]

: >"$log"
RESULT_PATH="$path2" bash "$root/scripts/.local/bin/jt" other
name2=$(awk '/new-session/ { for (i=1;i<=NF;i++) if ($i == "-s") print $(i+1) }' "$log")
[[ "$name1" != "$name2" ]]

: >"$log"
SESSION_EXISTS=1 RESULT_PATH="$path1" TMUX=inside bash "$root/scripts/.local/bin/jt" same
name1_target="=$name1"
grep -Fqx "has-session -t $name1_target" "$log"
grep -Fqx "switch-client -t $name1_target" "$log"

: >"$log"
SESSION_EXISTS=1 RESULT_PATH="$path2" bash "$root/scripts/.local/bin/jt" same
grep -Fqx "attach-session -t =$name2" "$log"

: >"$log"
SELECT_PATH="$path1" Z_MODE=list bash "$root/scripts/.local/bin/jtpop"
grep -Fqx '<-l>' "$query_log"
grep -Fqx 'new-session -s '"$name1"' -c '"$path1" "$log"

: >"$log"
SELECT_PATH='' Z_MODE=list bash "$root/scripts/.local/bin/jtpop"
[ ! -s "$log" ]

literal_path="$tmp/space #{session_name}.v1"
mkdir -p "$literal_path"
literal_path=$(cd -P "$literal_path" && pwd -P)
RESULT_PATH="$literal_path" bash "$root/scripts/.local/bin/jt" literal
grep -Fq " -c ${literal_path//#/##}" "$log"

printf 'jt/jtpop tests passed\n'
