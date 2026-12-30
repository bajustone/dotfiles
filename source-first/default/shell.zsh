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

  # pi opens with the Source First prompt and theme. In a task window without a Pi it
  # takes over this pane and becomes the task's. source-first only says how to start it,
  # so when that fails, or this is not a conversation in a terminal, you get plain Pi.
  alias pi-old='command pi'
  function pi {
    local plan shell=$$
    local -a added
    if [[ -t 0 && -t 1 ]]; then
      # Only the pane's own shell can be replaced: not a subshell, nor one with jobs to lose.
      (( ZSH_SUBSHELL || $#jobstates )) && shell=0
      plan=$(source-first --typed-pi $shell "$@") && added=(${(f)plan})
      [[ $added[1] == SOURCE_FIRST_PAIR=* ]] && exec env $added[1] $added[2] pi "${(@)added[3,-1]}" "$@"
    fi
    command pi "${added[@]}" "$@"
  }
  # The pair belongs to one Neovim and one Pi, never to a shell opened inside them.
  unset SOURCE_FIRST_PAIR SOURCE_FIRST_LEAD
  # After such a Pi exits, Ctrl-S r brings this shell back; continue the conversation.
  # Type it at the first prompt: until then a prompt theme may still hold the terminal.
  if [[ $TMUX == */source-first/tmux.sock,* && $(tmux display-message -p -t "$TMUX_PANE" '#{@sf-role} #{pane_pid}') == "PI $$" ]]; then
    function _source_first_again {
      add-zle-hook-widget -d line-init _source_first_again
      local file=$(tmux display-message -p -t "$TMUX_PANE" '#{@sf-session}')
      BUFFER='pi --continue'
      [[ -f $file ]] && BUFFER="pi --session ${(q)file}"
      zle .accept-line
    }
    autoload -Uz add-zle-hook-widget && add-zle-hook-widget line-init _source_first_again
  fi
fi
