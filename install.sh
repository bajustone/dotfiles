#!/usr/bin/env bash
set -euo pipefail

DOTFILES="$HOME/.dotfiles"
REPO="git@github.com:bajustone/dotfiles.git"
OS="$(uname)"

echo "=== Dotfiles Bootstrap ==="
echo "Detected OS: $OS"

# Refuse to touch an existing path unless it is the dotfiles checkout itself.
# Worktrees use a .git file, so validate with git rather than testing .git as a dir.
if [[ -L "$DOTFILES" ]]; then
    echo "Refusing symlink at $DOTFILES" >&2
    exit 1
elif [[ -e "$DOTFILES" ]]; then
    if [[ ! -d "$DOTFILES" ]] || ! checkout_root=$(git -C "$DOTFILES" rev-parse --show-toplevel 2>/dev/null) ||
       [[ "$checkout_root" != "$(cd "$DOTFILES" && pwd -P)" ]]; then
        echo "Refusing to replace existing non-checkout path: $DOTFILES" >&2
        exit 1
    fi
fi

# --- Phase 1: System packages ---
echo "--- Installing system packages ---"
if [[ "$OS" == "Darwin" ]]; then
    find_brew() {
        local candidate
        if command -v brew; then
            return
        fi
        for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
            if [[ -x "$candidate" ]]; then
                printf '%s\n' "$candidate"
                return
            fi
        done
        return 1
    }

    if ! BREW_BIN=$(find_brew); then
        echo "Installing Homebrew..."
        BREW_INSTALLER=$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)
        /bin/bash -c "$BREW_INSTALLER"
        if ! BREW_BIN=$(find_brew); then
            echo "Homebrew installation completed but brew was not found" >&2
            exit 1
        fi
    fi
    BREW_ENV=$("$BREW_BIN" shellenv)
    eval "$BREW_ENV"
    "$BREW_BIN" install stow git zsh tmux zsh-syntax-highlighting lazygit jq
elif [[ "$OS" == "Linux" ]]; then
    sudo apt update
    sudo apt install -y stow git zsh tmux zsh-syntax-highlighting curl build-essential jq fontconfig
    # lazygit isn't in default Ubuntu repos — install from GitHub release
    if ! command -v lazygit &>/dev/null; then
        LAZYGIT_VERSION=$(curl -s "https://api.github.com/repos/jesseduffield/lazygit/releases/latest" | grep -Po '"tag_name": "v\K[^"]*')
        LAZYGIT_ARCH=$(dpkg --print-architecture)
        [[ "$LAZYGIT_ARCH" == "amd64" ]] && LAZYGIT_ARCH="x86_64"
        curl -Lo lazygit.tar.gz "https://github.com/jesseduffield/lazygit/releases/latest/download/lazygit_${LAZYGIT_VERSION}_Linux_${LAZYGIT_ARCH}.tar.gz"
        tar xf lazygit.tar.gz lazygit
        sudo install lazygit /usr/local/bin
        rm lazygit lazygit.tar.gz
    fi
fi

# --- Phase 2: Install mise ---
echo "--- Installing mise ---"
if ! command -v mise &>/dev/null; then
    curl https://mise.jdx.dev/install.sh | sh
fi
export PATH="$HOME/.local/bin:$PATH"

# --- Phase 2b: Install uv ---
echo "--- Installing uv ---"
if ! command -v uv &>/dev/null; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
fi

# --- Phase 3: Clone dotfiles ---
echo "--- Setting up dotfiles ---"
if [[ ! -e "$DOTFILES" ]]; then
    git clone "$REPO" "$DOTFILES"
else
    echo "Dotfiles already cloned, pulling latest..."
    git -C "$DOTFILES" pull --ff-only
fi
cd "$DOTFILES"

# --- Phase 4: Stow mise first, then install tools ---
echo "--- Installing dev tools via mise ---"
stow -v mise
mise install
# Also keep the IDE pins, even if the global latest/lts versions move on.
while IFS=' "' read -r tool eq version _; do
    case "$tool" in
        bun|node) mise install "$tool@$version" ;;
    esac
done < source-first/mise.toml

# --- Phase 4b: zoxide (mise github backend broken on Linux, install via official script) ---
if ! command -v zoxide &>/dev/null; then
    echo "--- Installing zoxide ---"
    curl -sSfL https://raw.githubusercontent.com/ajeetdsouza/zoxide/main/install.sh | sh
fi

# --- Phase 5: Oh My Zsh ---
echo "--- Installing Oh My Zsh ---"
if [[ ! -d "$HOME/.oh-my-zsh" ]]; then
    sh -c "$(curl -fsSL https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)" "" --unattended --keep-zshrc
fi

# --- Phase 6: Powerlevel10k ---
echo "--- Installing Powerlevel10k ---"
P10K_DIR="${ZSH_CUSTOM:-$HOME/.oh-my-zsh/custom}/themes/powerlevel10k"
if [[ ! -d "$P10K_DIR" ]]; then
    git clone --depth=1 https://github.com/romkatv/powerlevel10k.git "$P10K_DIR"
fi

# --- Phase 6b: Nerd Font (MesloLGS NF, recommended for Powerlevel10k) ---
echo "--- Installing Nerd Font ---"
if [[ "$OS" == "Darwin" ]]; then
    FONT_DIR="$HOME/Library/Fonts"
else
    FONT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/fonts"
fi
mkdir -p "$FONT_DIR"
FONT_BASE="https://github.com/romkatv/powerlevel10k-media/raw/master"
for FONT_NAME in "MesloLGS NF Regular.ttf" "MesloLGS NF Bold.ttf" "MesloLGS NF Italic.ttf" "MesloLGS NF Bold Italic.ttf"; do
    if [[ ! -s "$FONT_DIR/$FONT_NAME" ]]; then
        FONT_TMP=$(mktemp "$FONT_DIR/.meslo-download.XXXXXX")
        if curl -fL "$FONT_BASE/${FONT_NAME// /%20}" -o "$FONT_TMP" && [[ -s "$FONT_TMP" ]]; then
            mv "$FONT_TMP" "$FONT_DIR/$FONT_NAME"
        else
            rm -f "$FONT_TMP"
            echo "Failed to download font: $FONT_NAME" >&2
            exit 1
        fi
    fi
done
if [[ "$OS" == "Linux" ]] && command -v fc-cache &>/dev/null; then
    fc-cache -f "$FONT_DIR"
fi

# --- Phase 7: Zsh plugins ---
echo "--- Installing zsh plugins ---"
mkdir -p "$HOME/.zsh"
[[ ! -d "$HOME/.zsh/zsh-autosuggestions" ]] && \
    git clone https://github.com/zsh-users/zsh-autosuggestions "$HOME/.zsh/zsh-autosuggestions"
[[ ! -d "$HOME/.zsh/zsh-autocomplete" ]] && \
    git clone https://github.com/marlonrichert/zsh-autocomplete.git "$HOME/.zsh/zsh-autocomplete"

# --- Phase 8: Backup and stow ---
echo "--- Stowing dotfiles ---"
backup_if_exists() {
    local backup suffix
    # Leave existing Stow links in place; restowing is safe on reruns.
    if [[ -e "$1" && ! -L "$1" ]]; then
        backup="$1.bak"
        suffix=1
        while [[ -e "$backup" || -L "$backup" ]]; do
            backup="$1.bak.$suffix"
            ((suffix += 1))
        done
        echo "Backing up $1 to $backup"
        mv "$1" "$backup"
    fi
}

backup_if_exists "$HOME/.zshrc"
backup_if_exists "$HOME/.p10k.zsh"
backup_if_exists "$HOME/.tmux.conf"
backup_if_exists "$HOME/.config/nvim"
backup_if_exists "$HOME/.config/tmux"
if [[ "$OS" == "Darwin" ]]; then
    backup_if_exists "$HOME/.config/omniwm"
fi

cd "$DOTFILES"
stow -R zsh
stow -R tmux
stow -R nvim
stow -R scripts
stow -R mise
if [[ "$OS" == "Darwin" ]]; then
    stow -R omniwm
fi

# --- Phase 9: TPM ---
echo "--- Installing TPM ---"
if [[ ! -d "$HOME/.tmux/plugins/tpm" ]]; then
    git clone https://github.com/tmux-plugins/tpm "$HOME/.tmux/plugins/tpm"
fi
~/.tmux/plugins/tpm/bin/install_plugins

# --- Phase 10: Secrets reminder ---
if [[ ! -f "$HOME/.zsh/secrets.zsh" ]]; then
    echo ""
    echo "=== ACTION REQUIRED ==="
    echo "Create $HOME/.zsh/secrets.zsh with your secrets."
    echo "See $DOTFILES/zsh/.zsh/secrets.zsh.example for template."
fi

# --- Phase 11: Default shell ---
if [[ "$SHELL" != *"zsh"* ]]; then
    echo "--- Setting zsh as default shell ---"
    chsh -s "$(which zsh)"
fi

echo ""
echo "=== Done! ==="
echo "Restart your shell or run: exec zsh"
echo "Then open tmux and press prefix + I to install tmux plugins."
echo "Nvim plugins will auto-install on first launch."
