[[ "$(uname)" != "Darwin" ]] && return

# Homebrew (Apple Silicon and Intel); do not fail shell startup if it is absent.
BREW_BIN="$(command -v brew 2>/dev/null || true)"
if [[ -z "$BREW_BIN" ]]; then
  for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [[ -x "$candidate" ]]; then
      BREW_BIN="$candidate"
      break
    fi
  done
fi
if [[ -n "$BREW_BIN" ]]; then
  eval "$("$BREW_BIN" shellenv)"
  BREW_PREFIX="$("$BREW_BIN" --prefix)"
else
  BREW_PREFIX=""
fi

# zsh-syntax-highlighting (homebrew)
if [[ -n "$BREW_PREFIX" && -r "$BREW_PREFIX/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh" ]]; then
  source "$BREW_PREFIX/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh"
fi

# pnpm
export PNPM_HOME="$HOME/Library/pnpm"
case ":$PATH:" in
  *":$PNPM_HOME:"*) ;;
  *) export PATH="$PNPM_HOME:$PATH" ;;
esac

# bun
export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"
[ -s "$BUN_INSTALL/_bun" ] && source "$BUN_INSTALL/_bun"

# flutter
export PATH="$HOME/.local/flutter/bin:$PATH"

# Ruby (homebrew)
if [[ -n "$BREW_PREFIX" ]]; then
  [[ -d "$BREW_PREFIX/opt/ruby/bin" ]] && export PATH="$BREW_PREFIX/opt/ruby/bin:$PATH"
  if [[ -d "$BREW_PREFIX/opt/ruby/lib" ]]; then
    export LDFLAGS="${LDFLAGS:+$LDFLAGS }-L$BREW_PREFIX/opt/ruby/lib"
  fi
  if [[ -d "$BREW_PREFIX/opt/ruby/include" ]]; then
    export CPPFLAGS="${CPPFLAGS:+$CPPFLAGS }-I$BREW_PREFIX/opt/ruby/include"
  fi
fi
[[ -d "$HOME/.gem/ruby/4.0.0/bin" ]] && export PATH="$HOME/.gem/ruby/4.0.0/bin:$PATH"

# PostgreSQL
if [[ -n "$BREW_PREFIX" && -d "$BREW_PREFIX/opt/postgresql@17/bin" ]]; then
  export PATH="$BREW_PREFIX/opt/postgresql@17/bin:$PATH"
fi

# Java is managed by mise (see 20-tools.zsh).
