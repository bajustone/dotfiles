# Linked into ~/.zsh while Source First is the default. See source-first/README.md.
if command -v source-first >/dev/null && [[ -e ~/.config/nvim-source-first/init.lua ]]; then
  # nvim, vi, vim, $EDITOR and git all use the Source First editor.
  export NVIM_APPNAME=nvim-source-first
  alias nvim-old='NVIM_APPNAME=nvim nvim'
  # jt NAME opens that project here instead of in a plain tmux session.
  jt() {
    (( $# )) || { print -u2 'usage: jt QUERY...'; return 2 }
    local dir
    dir=$(zoxide query -- "$@") && source-first "$dir"
  }
fi
