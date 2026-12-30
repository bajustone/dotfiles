# Powerlevel10k instant prompt. Must stay at the top.
if [[ -r "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh" ]]; then
  source "${XDG_CACHE_HOME:-$HOME/.cache}/p10k-instant-prompt-${(%):-%n}.zsh"
fi

export PATH="$HOME/bin:$HOME/.local/bin:/usr/local/bin:$PATH"

# Source modular configs (alphabetical order via numbered prefixes)
for conf in "$HOME/.zsh/"[0-9]*.zsh; do
  [[ -f "$conf" ]] && source "$conf"
done

# Source local secrets (not in git)
[[ -f "$HOME/.zsh/secrets.zsh" ]] && source "$HOME/.zsh/secrets.zsh"

# Fix virgl/Parallels GPU compatibility (GL_EXT_shader_texture_lod unsupported)
# export LIBGL_ALWAYS_SOFTWARE=1

# opencode
export PATH=/Users/bajustone/.opencode/bin:$PATH

# Added by LM Studio CLI (lms)
export PATH="$PATH:/Users/bajustone/.lmstudio/bin"
# End of LM Studio CLI section


## [Completion]
## Completion scripts setup. Remove the following line to uninstall
[[ -f /Users/bajustone/.dart-cli-completion/zsh-config.zsh ]] && . /Users/bajustone/.dart-cli-completion/zsh-config.zsh || true
## [/Completion]

export PATH="/Users/bajustone/.shorebird/bin:$PATH"
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
export PATH="$HOME/Library/Android/sdk/emulator:$PATH"
export MERIDIAN_NO_FILE_CHANGES=1
