# Adopting Source First

A reversible checklist. Source First runs beside your normal Ghostty, tmux, Neovim and Pi setup; adopting it means choosing to type `source-first`. See [README.md](README.md) for daily use.

**What adoption never does**

- Change your default shell, shell startup files, default terminal, editor or global tmux, Ghostty, Neovim or Pi settings, unless you turn on [`--default`](#make-it-the-default).
- Run `install.sh`. That bootstraps a whole machine: it installs packages, pulls this repository and restows every profile.
- Upgrade, restart or close a task that is already open.
- Start an agent for you beyond the lead Pi in each task you explicitly open.

Pi login, settings, models, extensions and project trust are **shared** with normal Pi. A change made inside a Source First Pi can affect your normal one. The files you edit are real.

## Upgrading from the Python launcher

This is a runtime change, not a data migration. Existing task names, worktrees, session files, review checkpoints and pair IDs carry over. Keep the state and data directories. Nothing needs to be imported or cleared.

1. Before changing versions, finish any checks, save Neovim buffers and keep a separate copy of unsent Pi drafts. Note which agents are still writing. **Old Neovim processes call helpers by filename.** Close those editors with `:qa` when ready; they need reopening after the upgrade. Don’t kill the tmux server.
2. Install the versions in [mise.toml](mise.toml) with `mise install bun@1.5.0 node@26.15.1`. The launcher never fetches a runtime. After updating the checkout, run `source-first --setup-pi`, then `source-first --doctor`. Check both the Bun path and the Pi adapter.
3. Use `Ctrl-S r` on an **exited Neovim**. An existing Pi can keep running its versioned adapter. To switch it too, let work finish and save your draft separately. Close its old pane when safe and use `Ctrl-S |`, then `p`, to reopen it. Restarting a menu-launched Pi or typing `/reload` can reuse its original adapter path.
4. To try the old launcher again, run it by absolute path in a separate checkout of the previous revision. Keep the corresponding installed Pi adapter. Use a disposable state directory for experiments. Reopening a project on the same server attaches to its existing processes; it does not change their software.

## Adding Activity history to an existing installation

There is nothing to import: [Activity history](README.md#activity-history) starts empty and records only newly observed events in paired workspaces. It is on by default; `source-first --history off` stops new writes.

1. After updating the checkout, run `source-first --setup-pi`, then `source-first --doctor`.
2. Replace the editor and Pi when it is safe; don't restart working agents for this. Save buffers, quit Neovim with `:qa` and use `Ctrl-S r` in its exited pane. For Pi, let work finish, save your draft, close its pane and reopen it with `Ctrl-S |`, then `p`. `/reload` is not enough. Until then, expect missing keys and gaps.
3. For `Ctrl-S y` on a tmux server that is already running, load the profile into it as shown in [step 5](#5-move-work-over-one-task-at-a-time).

## Adding the diagnostic log to an existing installation

[Diagnostic logging](README.md#when-something-goes-wrong) is on by default in paired workspaces and starts empty. Run `source-first --setup-pi`, then replace Neovim and Pi as described above. Until then `source-first --diagnose` lists them as running without a log.

## 1. Before you start

- [ ] Install the pinned Bun and Node.js versions with `mise install bun@1.5.0 node@26.15.1`. The acceptance drivers also need Python 3.9+.
- [ ] Save all editors, and copy any unsent Pi draft you care about to a file.
- [ ] Look at uncommitted work with `git status --short` in this repository and in the projects you will open. Leave it in place; nothing here needs a clean tree.
- [ ] Confirm a preflight backup exists. List names only:

  ```sh
  ls -ld "${XDG_STATE_HOME:-$HOME/.local/state}"/source-first/backups/preflight-*
  ```

  Backups are private to this machine. They can contain personal settings, so do not commit, upload or paste them. Another machine will not have them: copy your own Ghostty, tmux, Neovim and Pi settings somewhere owner-only first.

## 2. Run the acceptance suite

From the dotfiles root, when nobody is editing the tree:

```sh
bash tests/source-acceptance.sh --check   # prerequisites only
bash tests/source-acceptance.sh           # prerequisites, then the core suites
```

- [ ] It ends with `ACCEPTED`. A missing tool, runtime, cached package or test file stops it before any suite runs. A failing suite does not hide the others, but the result is still `NOT ACCEPTED`.

It installs nothing outside disposable directories and sets offline flags; it is not a network sandbox. It uses private tmux servers and a loopback model, never your running workspace. Provider keys are not passed to the suites.

The additional `python3 tests/source-child.py` trial is separate because it needs macOS sandbox-exec, Pi 1.12.0, pi-vim 0.16.0 and a local pi-subagents installation (tested with 0.91.0). It runs real foreground and background children with a loopback model, not your provider. Add `--takeover` to check the lead hold, a surviving background writer, draft preservation and guarded save.

If a prerequisite is missing, check your PATH, fzf and the language servers. Run any necessary profile setup commands by path if you haven't added the link yet:

| Command | Effect |
| --- | --- |
| `npm cache add pi-vim@0.16.0` | Fetches the package into npm's cache. Needs the network. |
| `source-first --setup-pi` | Installs the pinned prompt editor in Source First's own data directory. Needs the network unless cached. |
| `source-first --setup-editor` | Snapshots pinned plugins already on this machine. No network. |

## 3. Try it without activating

Run the launcher by path. No link or shell change is needed. **Check the doctor's `Pi prompt:` line before launching.** It must end in `profile-…/profile.ts`, not “native” or “outdated”. Rerun `~/.dotfiles/scripts/.local/bin/source-first --setup-pi` after adapter changes. In a new pane confirm the INSERT badge and review hint before typing; without the adapter, Enter can send immediately.

```sh
~/.dotfiles/scripts/.local/bin/source-first --doctor
~/.dotfiles/scripts/.local/bin/source-first --ghostty /path/to/a/trusted/checkout
```

For a trial that cannot touch existing Source First sessions, give it its own state directory and keep using the same value to return to it:

```sh
XDG_STATE_HOME="$HOME/.local/state/sf-trial" ~/.dotfiles/scripts/.local/bin/source-first --ghostty /path/to/checkout
```

Named tasks created there are real worktrees and branches. Use trial-only names (such as `trial-retry`): the branch name is shared with your normal Source First profile and outlives the trial. Don't discard the state directory. The project key (`Ctrl-E`), popup keys (`Ctrl-S s`, `t`, `f`) and pane-menu actions also need step 4, because they look up `source-first` on PATH.

## 4. Activate

- [ ] See what is there now: `ls -l ~/.local/bin/source-first`. If it already points into this checkout, you are done. If it is anything else, stop and find out what it is.
- [ ] If nothing is there, add the one link. Without `-f`, this refuses to replace an existing file:

  ```sh
  ln -s ../../.dotfiles/scripts/.local/bin/source-first ~/.local/bin/source-first
  ```

- [ ] Open a new shell and run `source-first --doctor`.

The link points at the working tree, so later edits to this repository apply to the next launch.

## 5. Move work over, one task at a time

Open tasks keep the programs, adapter and pairing they started with. Reattaching, `/reload` and `Ctrl-S r` do not upgrade an old Pi pane. Either leave an old task to finish as it is, or replace it deliberately:

- [ ] Let its agents finish or stop them. Save the Neovim buffers and any unsent Pi draft or staged snapshot.
- [ ] Exit both programs, then close only that window with `Ctrl-S &` and confirm.
- [ ] Reopen it with `source-first --task NAME /path/to/checkout`. The worktree and branch are reused, not recreated. Use `/resume` for the saved conversation.

A new named task starts at the committed HEAD and **does not include uncommitted edits**. Use `--task main` to continue with those.

A private tmux server that is already running also keeps its old key bindings. To add the pane menus and new navigation keys without closing anything, load the profile into that server only. This changes the key bindings, not the running programs or their command lines:

```sh
tmux -S "${XDG_STATE_HOME:-$HOME/.local/state}/source-first/tmux.sock" source-file "$HOME/.dotfiles/source-first/tmux.conf"
```

### Changed navigation keys

| Keys | Action |
| --- | --- |
| `Ctrl-H/J/K/L` | Move left/down/up/right. H/L stop at the edge; J/K go to the program when there is no pane that way. |
| `Ctrl-E` | Open the project picker directly, without a prefix. **This replaces `Ctrl-S p`.** |
| `Ctrl-S p` / `Ctrl-S n` | Previous / next window |
| `Ctrl-S y` | Browse [Activity history](README.md#activity-history) |
| `Ctrl-S h/j/k/l` | Resize left/down/up/right: 20 columns or 7 rows. Repeat the letter without the prefix while resize-repeat mode is active. |
| `Ctrl-S Ctrl-H/J/K/L/E` | Send the native control key. Keep Ctrl held for the second key. Pi's model picker is now **`Ctrl-S Ctrl-L`**, not `Ctrl-S l`. |
| `Ctrl-S s/t/f/w/a/m/x/d/r`, `Ctrl-S 1`–`9` | Session picker / task / fleet / tree / last window / zoom / confirm close pane / detach / restart exited pane; numbered windows. Unchanged. |

### Open panes: where, then what

First choose **Open right** with `Ctrl-S |` (or `Ctrl-S v`), **Open below** with `Ctrl-S -`, or **New window** with `Ctrl-S o`. Then select an item. Shell is first, so Enter opens a shell; Esc opens nothing.

| Menu | Items and menu keys |
| --- | --- |
| Open right / Open below | Shell (`s`), Pi (`p`), Neovim (`e`), Lazygit (`g`), Command… (`:`) |
| New window | Shell (`s`), New task (`t`), Lazygit (`g`), Command… (`:`) |

Pi and Neovim appear only in task windows. Choosing an existing one focuses it; it does not create a second lead or editor. Shell closes on exit. Lazygit closes unless it failed. Command uses the shell non-interactively, so do not rely on interactive aliases. Its output stays visible until you close the pane; `Ctrl-S r` reruns it.

To restore a **closed Pi pane**, return to its task window, press `Ctrl-S v`, then `p`. It rejoins the running Neovim's pair and continues the latest saved task conversation. An already-open Pi is only focused. Unsent drafts and staged snapshots are not recovered: save them before closing. Use `/resume` if you need a different saved conversation. An older task can show **“This Neovim predates pairing”**. Save its buffers and quit that Neovim with `:qa`. In its exited source pane, press `Ctrl-S x` and confirm to close it; then press `Ctrl-S |` and choose Neovim (`e`). This new launch records the task's pair. `Ctrl-S r` alone cannot migrate an old command line that has no pair. Reloading the tmux profile alone does not upgrade an old task's adapter or create pairing metadata it never had.

## 6. Seeing tasks and agents

| Action | What it does |
| --- | --- |
| `Ctrl-E` | Search open projects and recently visited Git roots. Needs fzf. |
| `Ctrl-S s` | Search open project sessions only; never starts one. `Ctrl-X` closes the selected one, asking first if anything is running. Needs fzf. |
| `source-first --fleet` | Lists open tasks and their Pi state. Read-only: it does not start, stop, message or change anything. |
| `Ctrl-S f` | Pick a task from that list and switch to it. Needs fzf. |
| `Ctrl-S y`, `Space ph` or `source-first --timeline` | Browse [recorded activity](README.md#activity-history) across projects. Not live, and no controls over tasks. |
| `F7` in the lead Pi | Inspect that Pi's agents. |
| `Space pt` in Neovim | Follow the paired lead here. `r` refreshes, `q` closes. `T` / `H` ask to hold / release new lead tools, never child runs. |

The ACTIVE column counts active fleet entries, including workflow coordinators. `-` means unknown, **not** zero. Check older and unrecognised windows separately using `Ctrl-S w`; a missing row is not proof that work stopped.

Nothing here activates agents automatically. Opening a task, the fleet or the inspector does not launch or delegate to a child. You ask the lead for that.

## 7. Checks only you can do

These need your login, a real window or your eyes. A passing suite does not cover them. Use a disposable checkout.

- [ ] In Pi, confirm the expected account and model. If needed, run `/login` yourself; never put credentials in this repository.
- [ ] Send one harmless prompt and get a reply from the real provider.
- [ ] In the Ghostty window: Insert Enter adds a line, `Shift-Enter` opens the review, `Esc` cancels the review, and Insert `Ctrl-Y` sends without review. Check `Alt-Enter` during a run.
- [ ] `Ctrl-H/J/K/L` move in the expected direction. H/L stop at the edge; J/K still reach the program with no pane that way. `Ctrl-S h/j/k/l` resize and repeat. `Ctrl-S Ctrl-L` opens Pi's model picker; `Ctrl-S l` resizes. `Ctrl-S m` zooms and Backspace still deletes text.
- [ ] Open right/below/new-window menus (`Ctrl-S v`, `Ctrl-S -`, `Ctrl-S o`) show the expected items. Esc opens nothing; Enter opens Shell. Close a disposable Pi after saving its draft, then choose Pi from the task's pane menu: it restores the saved conversation and source pairing, not the unsent draft.
- [ ] Ask Pi about a file, press `F9`, then Enter: it opens in Neovim at that line. Let Pi edit the file you are reading: your line stays put and new lines turn green until `Esc`.
- [ ] `grr` on a function lists its callers below your code. `Tab` goes through Changes, Agents and Checks. `Esc` closes it and your code has not moved.
- [ ] `Space gt`, then `c` and your project's test command: each test is listed, and `Enter` on one opens it.
- [ ] The row above Pi shows its model, effort and context use, and follows `Space pm`.
- [ ] `Ctrl-E` opens projects, `Ctrl-S s` opens sessions, and `Ctrl-S p/n` navigate windows. Colours, font and the status line are readable at your usual window size.
- [ ] `Space pa` stages a selection in the paired Pi without sending it. `F6` shows it. In a patch (`Space gv`) it stages the hunk.
- [ ] `Space pm` and `Space pe` list your real models and efforts, and Pi's footer shows the choice.
- [ ] `Ctrl-S f` lists the expected tasks and switches to the right one. `F7` opens and closes without changing the draft.
- [ ] After a prompt and a check, `Ctrl-S y` and `Space ph` show new rows. `Enter` inspects one, `v` on a check compares without running it, and `q` returns to your work.
- [ ] `Ctrl-S d`, then the same launch command: both programs and the draft are still there.
- [ ] Open your normal terminal, tmux, `nvim` and `pi`. They look and behave as before.

Adopt it once every box is checked. Until then, use your normal tools for work that matters.

## If something goes wrong

Start with the smallest step. None of these discard work.

| Problem | Do this |
| --- | --- |
| Anything feels wrong | Stop typing. Check running work before editing the same files elsewhere. Detach with `Ctrl-S d` only if it is safe to leave the tasks running. |
| The Vim prompt misbehaves | `SOURCE_FIRST_NATIVE_PI=1 source-first --detach /another/checkout`, for a new window only. Native Enter sends immediately. |
| A pane says it exited | `Ctrl-S r` reruns that pane's original command. A Command pane deliberately stays visible after exit. In Pi, use `/resume` if its original command starts a fresh conversation. |
| The Pi pane was closed | In the same task window, `Ctrl-S v`, then `p` (or choose Pi from Open below). It rejoins the running Neovim and continues the latest saved task conversation. Drafts and staged snapshots are gone. |
| The machine restarted or the server is gone | Run the same launch command. Worktrees remain and saved conversations can be resumed. Unsent drafts and staged snapshots are gone. Neovim may offer a swap file: recover and compare before saving. |
| The launcher refuses a branch, worktree or server | Do not force it. Inspect `git worktree list` and `git status` in that checkout, then fix the cause. |
| Source First itself is broken | Open the files directly. Task checkouts are ordinary Git worktrees under `${XDG_STATE_HOME:-$HOME/.local/state}/source-first/worktrees`. |
| A normal setting has changed | Compare that one file with the preflight copy and restore only the lines you want. Don't copy the backup over newer work. |

Do not use `git reset --hard`, `git clean`, `git worktree remove --force`, or a bare `tmux kill-server` as a recovery step.

## Make it the default

Once the checks above pass: `source-first --default on`. See [the README](README.md#make-it-the-default) for what changes. In a new shell, `nvim`, `jt` and [`pi`](README.md#type-pi) then open the Source First versions; `nvim-old` and `pi-old` start your previous ones. `source-first --default off` is the first step of going back.

## Go back

1. **Detaching does not stop agents or provider usage.** Before resuming edits in the same checkout, inspect the lead and its children. Let them finish, or deliberately interrupt the lead from the Pi prompt with F8 and stop remaining children individually with the native controls. Verify in the panes, including older windows. Then detach and use your normal tools. No default application depends on Source First.
2. To remove the command as well, check that the link points into this checkout, then `unlink ~/.local/bin/source-first`. To return, repeat step 4.
3. To stop the private server, save and exit every task first, then follow "Verify and roll back" in the README.

Keep the `source-first` state directory. It holds task worktrees with possibly uncommitted work, Pi conversations, Activity history and the preflight backups. Its data directory can stay too; normal tools don't use it.
