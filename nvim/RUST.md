# Rust in Neovim

## Tools

Rust stays managed by rustup, not mise. Install these components for each toolchain you use:

```sh
rustup component add rust-analyzer rust-src rustfmt clippy
```

The analyzer starts in the Cargo workspace and honors `rust-toolchain.toml`.
Clippy runs on save. Build scripts and procedural macros are enabled.
Default Cargo features are preserved; mutually exclusive features are not forced on.
Rust and TOML Treesitter parsers are installed automatically.

Debugging uses `lldb-dap`, found on PATH or through `xcrun` on macOS.
On macOS, install Xcode or Command Line Tools; on Linux, install your distribution's LLDB package.

## Keys (Space is the leader)

| Key | Action |
| --- | --- |
| `<leader>Rr` | Cargo run |
| `<leader>Rt` | Cargo test |
| `<leader>Rc` | Clippy on all targets |
| `<leader>Rb` | Cargo build |
| `<leader>Rd` | Build and debug a binary; choose a target if needed |
| `<leader>RT` | Build and debug a test executable |
| `<leader>Re` | Debug REPL |
| `<leader>Rs` | Debug scopes sidebar |
| `<leader>Rx` | Stop debugger |
| `F5` / `F9` | Continue / toggle breakpoint |
| `F10` / `F11` / `Shift-F11` | Step over / into / out |
| `<leader>f` | Format with rustfmt (also runs on save) |
| `<leader>ih` | Toggle inlay hints |
| `K` / `grd` / `grr` / `grn` / `gra` | Hover / definition / references / rename / code action |

Cargo tasks save the current buffer. Debug builds use Cargo's reported executable paths,
so workspaces and custom target directories work. Test debugging runs the selected
executable's test suite, not just the test under the cursor.

## Verification

From the dotfiles checkout:

```sh
nvim --headless -u NONE -i NONE -n -l nvim/tests/config_spec.lua
nvim --headless -u NONE -i NONE -n -l nvim/tests/rust_smoke.lua
```

The integration check builds a temporary dependency-free crate and verifies LSP,
Treesitter, formatting, Clippy, Cargo tests, and an actual LLDB breakpoint.
It requires the installed tools above and does not download dependencies.

Configuration reference: <https://rust-analyzer.github.io/book/configuration.html>.
