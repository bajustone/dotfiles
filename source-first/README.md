# Source First

**Source First is a keyboard-first IDE for working with Pi.** It’s for the days when you spend more time steering agents and reviewing their work than writing every line yourself. The goal is to let you leave a task, come back later, and decide what to keep, question or change without reconstructing the work from chat.

## What should you be able to do?

- **Know who’s still working.** [See which projects need you](#follow-concurrent-work) and whether background agents are still active after the lead finishes. [Look back across projects](#activity-history) at what was observed while you were away.
- **Review the code on your own terms.** [Compare saved files](#review-and-manual-edits) against a checkpoint you choose. A follow-up question or a commit shouldn’t erase the comparison.
- **Check the evidence.** [Find the reply, tool call or result](#pi-conversation) behind a claim. See whether a passing local check still describes the files on disk.
- **Take over and hand back deliberately.** Hold new tool calls on the lead, check for other writers, compare your draft with disk and save. Releasing the hold doesn’t send a message or restart work.

For example, Pi says a retry bug is fixed. You pin the baseline from before the fix, ask how it handles a timeout, and switch projects while Pi answers. When you return, you can still see the full diff alongside the explanation, check what was tested and edit the same file yourself.

Neovim keeps the source and review on the left; Pi keeps the conversation on the right. tmux keeps both running when you switch tasks or detach. **The files on disk are the source of truth.** An agent’s “done” is neither a passing check nor your approval.

## Get started

[Try it, verify it and go back safely](MIGRATION.md). Source First can run beside your normal setup or [be the default](#make-it-the-default). Install the [pinned tools](mise.toml) once with `mise install bun@1.5.0 node@26.15.1`. On an existing installation, see [upgrading from the Python launcher](MIGRATION.md#upgrading-from-the-python-launcher) first.

Run from a trusted checkout:

```sh
source-first --doctor
source-first --ghostty .    # new Ghostty instance, separate config
source-first .              # attach here, or open Ghostty if already in another tmux
source-first --detach .     # prepare without taking focus
source-first --pick         # search open and recently visited projects
source-first --pick-session # switch to an existing project session only
source-first --fleet        # list existing tasks, leads and active entry counts
source-first --pick-agent   # switch to an existing task; never send or start one
source-first --timeline     # browse recorded activity across projects; not live
source-first --diagnose     # what went wrong recently, and what runs now
source-first --task retry . # open/create an independent task
source-first --task main .  # return to the original checkout
```

The executable lives in `scripts/.local/bin/source-first` (the `scripts` Stow package). Run it in place or via a symlink, not a standalone copy. Use `~/.local/bin/source-first` if your shell hasn't refreshed its command cache. Requires the mise installation of Bun shown above, Git, tmux 3.5+ with `tmux-256color` terminfo, Neovim and native Pi on Node.js. The tested stack uses tmux 3.6a, Neovim 0.11.6 and Pi 1.12.0. The Ghostty config was validated with 1.4.0. Normal launches never install or update packages.

## Make it the default

```sh
source-first --default on       # then reload Ghostty with Cmd-Shift-, and open a new shell
source-first --default status
source-first --default off      # puts everything back
```

| You do | What happens |
| --- | --- |
| Open a Ghostty window | Your last workspace. If one is already on screen, the project picker, so two windows never mirror each other. |
| Press `Esc` in that picker, or detach with `Ctrl-S d` | A normal shell in the same window |
| `nvim`, `vi`, `vim`, `git commit` | The Source First editor. `nvim-old` starts your previous one. |
| `pi` | Pi with the Vim prompt and theme. [More](#type-pi) |
| `jt NAME` | That project in Source First |

It adds one line to your own Ghostty config and two links, `~/.config/nvim-source-first` and `~/.zsh/90-source-first.zsh`. It does not edit your zsh, tmux or Neovim files, and it stops before changing anything if something of yours is in the way. If Source First cannot start, the window says so and gives you a normal shell. Plain `tmux` still starts your normal tmux, and sessions already running there are not affected. Undo history and recent files are kept separately from your previous Neovim.

On another machine, run it once after `--setup-editor` and `--setup-pi`.

### Type `pi`

In any shell, `pi` starts with the Source First prompt and theme. Your arguments work as usual, and conversations stay where Pi normally keeps them. A prompt you type after `pi` is sent at once, without a preview. `pi-old` starts plain Pi.

**In a task window whose Pi pane is closed, it becomes that task's Pi**, in the pane you typed it in. `Space pa` reaches it, and the title row and tab show its state. The shell is replaced: when Pi exits, `Ctrl-S r` continues the conversation and `Ctrl-S x` closes the pane. This needs a shell opened from the menu in the task's own directory, without background jobs. Otherwise, or if the task already has a Pi, you get a separate one that is not linked to Neovim.

A task's Pi uses the task's own saved conversations, so `pi --continue` picks up where a closed Pi pane left off. To bring in another conversation, choose it: `pi --resume` or `pi --session FILE`. While the window is open, reopening its Pi returns to the conversation it last had.

Plain Pi still runs for commands such as `pi install`, `--print`, `--mode`, `--help` and `--no-extensions`, in pipes and scripts, and if the prompt is missing or outdated; `source-first --setup-pi` fixes that. A `--theme` of yours replaces the Source First one, and an `--extension` loads beside the prompt.

## Visual profile

[The design file](source-first.fig) includes full and compact layouts, focus states, and workflow examples. Terminal cells replace the vector icons and borders. Open tasks keep the UI they started with; after updating, run `source-first --setup-pi` before launching a new one.

- Ghostty uses its built-in Catppuccin Mocha palette with Menlo 13 pt, a mauve cursor and 20% extra line height. Use `--ghostty` to get this profile, rather than the current terminal's settings.
- The top bar names the project, then one tab per task with its state in colour; the tab you are in is underlined. A peach block means Pi needs an answer. The checkout fingerprint appears only while two open sessions share a name, and in the pickers. The right side is blank unless another project needs you, the pane is zoomed, or it has exited. The bar and pane titles have no key hints.
- A full cell of the dark canvas separates Files, the editor and Pi. The pane that has your keys is lighter. A muted violet rail and fine rules mark focus. File icons show type, not Git state: for example TypeScript is blue, JavaScript yellow and Markdown teal. The other panes stay dark, even below the last line of a short file.
- Neovim and Pi each draw a title in their first row, level with each other. A solid mauve title shows where your keys go: `send.ts › send()` and `π pi:retry  needs you`. Pi's checkout, model, effort and context use sit immediately above the prompt. Context turns peach above 80% and red above 95%. The provider and meter give way before the checkout in narrow panes; regular screen mode and panes under eight rows use the bottom bar. A detached checkout shows the worktree and commit; outside Git you see the folder. An unreadable checkout says `checkout unknown`, not the last branch. Teal marks Pi replies, list markers and tool names. A shell or tool has no title; its border turns mauve while it has the keys.
- Neovim's title has the path and the function around the cursor (from Tree-sitter), with unsaved, read-only and disk-change marks. The status line shows mode and branch, then the keys that work right now, position, changes and the last check. Only the focused pane offers keys. A white badge means you can type text; a mauve badge means keys are commands. LTeX's spelling and grammar notes appear only on the line you are on; a sign marks the other lines.
- `source-first-mocha.json` is the shared Pi/Neovim palette. Pi loads it with `--theme` and `--use-theme` for this launch only. Pi keeps its own model and effort controls, dialogs, sessions and extensions; only the drawing of the conversation, prompt and bottom bar changes. Token and cost figures are in `/session`. The look relies on parts of Pi 1.12 that can change: if one no longer fits, that part falls back to Pi's own drawing.

**Upgrading an open workspace:** reattaching does not replace running applications. To try the new UI without closing them, run the following from the dotfiles root, choosing a different trusted checkout. The first command applies tmux settings to the private server only. Existing Pi and Neovim processes keep their current themes.

```sh
tmux -S "${XDG_STATE_HOME:-$HOME/.local/state}/source-first/tmux.sock" source-file "$PWD/source-first/tmux.conf"
source-first --ghostty /path/to/another/checkout
```

For an existing project, save work, exit both programs, then close its old tmux window with `Ctrl-S &` and confirm. Reopen the project with the launcher. Don't use the restart key to upgrade an old Pi pane: tmux would reuse its original command line.

## Use

Neovim starts on the left, with a file tree beside your recent files when space permits. Below 120 columns, a new workspace gives both panes equal space. The tree stays closed below 72 editor columns. Press Enter to open a file, `Space e` to hide or show the tree, `Space sf` to search and `Space ww` to write. Press `Space` and wait to see every shortcut. Clean files refresh on focus, buffer entry or cursor idle, and while you work in the paired Pi pane. [Your place is kept](#watch-edits-land) when they do. Unsaved buffers are not force-reloaded. This does not lock files against external writers.

**`Ctrl-H/J/K/L` move left/down/up/right, without a prefix: first between Neovim's own splits, then between panes.** H/L stop at the edge instead of wrapping. J/K go to the focused program when there is no pane in that direction, so `Ctrl-J` can still add a line in a bottommost Pi prompt. Changing pane leaves zoom. These are directions, not fixed Neovim/Pi destinations.

**`Ctrl-E` opens projects directly**, including recently visited Git roots. It replaces `Ctrl-S p`; `p` and `n` now navigate windows. To send a program its native `Ctrl-E`, press `Ctrl-S`, release, then `Ctrl-E`.

**Find the keys:** press `Space ?` in Neovim or Pi Normal mode, or `Ctrl-S ?` from any workspace pane. The guide is read-only; `j/k` scroll and `Esc` closes it.

For the other actions press `Ctrl-S`, release, then press:

| Key | Action |
| --- | --- |
| `\|` / `v` | Choose what to open to the right |
| `-` | Choose what to open below |
| `o` | Choose what to open in a new window |
| `h` / `j` / `k` / `l` | Resize left/down/up/right by 20 columns / 7 rows. Repeat these letters without the prefix while resize-repeat mode is active. |
| `Ctrl-H/J/K/L/E` | Send the native control key to the focused program. Keep Ctrl held for the second key: `Ctrl-S Ctrl-L` opens Pi's model picker; `Ctrl-S l` resizes. |
| `p` / `n` | Previous / next window |
| `m` | Zoom or restore the active pane |
| `s` | Search open project sessions in the themed modal (fzf) |
| `f` | Search the agent fleet across projects; Enter switches task, Esc cancels |
| `y` | Browse [activity history](#activity-history) across projects |
| `t` | Open/create a named task; Esc or an empty name cancels |
| `w` | Browse windows and panes in the tmux tree |
| `1`–`9` / `a` | Switch by window number / return to the previous window |
| `x` | Close the focused pane after confirmation; save work first |
| `d` | Detach, leaving processes running |
| `r` | Restart an exited pane, never replace a running one |
| `R` | [Load the current version](#load-a-new-version) of tmux, Neovim and Pi in this window |
| `Ctrl-S` | Forward literal Ctrl-S |

### Open a pane: where, then what

Choose the location first: `Ctrl-S |` (or `Ctrl-S v`) for **Open right**, `Ctrl-S -` for **Open below**, or `Ctrl-S o` for **New window**. Then choose an item by its menu key or use the arrow keys and Enter. **Shell is first, so Enter opens a shell. Esc opens nothing.**

| Menu | Items |
| --- | --- |
| Open right / Open below | Shell (`s`), Pi (`p`), Neovim (`e`), Lazygit (`g`), Command… (`:`) |
| New window | Shell (`s`), New task (`t`), Lazygit (`g`), Command… (`:`) |

Pi and Neovim are offered only in task windows. Each task has at most one of each: choosing one that is already open focuses it rather than creating a duplicate. Use **New task** when you need a separate Neovim/Pi pair and worktree.

A shell pane closes when its shell exits. Lazygit closes on success but stays visible on failure. Command runs through the shell **non-interactively**, so do not rely on interactive aliases; use executable names or explicit shell commands. Its output stays visible after exit until you close the pane; `Ctrl-S r` runs that command again. Extra panes and utility windows are real processes, not read-only previews.

**Bring back a closed Pi pane:** in its task window, press `Ctrl-S v`, then `p` (or choose Pi from Open below). The replacement rejoins the running Neovim's pair and continues the task's latest saved conversation. If Pi is already open, this only focuses it. An unsent draft and its staged source [come back with the conversation](#close-and-come-back). A task window created before pairing metadata was recorded can show **“This Neovim predates pairing”**. Save its buffers and quit that Neovim with `:qa`. In its exited source pane, press `Ctrl-S x` and confirm to close it; then press `Ctrl-S |` and choose Neovim (`e`) to reopen with the task's pair. Do not use `Ctrl-S r` for this migration: the old command line has no recorded pair.

## Pi conversation

Install once with `source-first --setup-pi`, then check `source-first --doctor`. This fetches **pi-vim 0.16.0** using npm with package scripts disabled, verifies the pinned SHA-512 digest before extraction and installs the editor and a versioned adapter into `${XDG_DATA_HOME:-$HOME/.local/share}/source-first`. Use `npm_config_offline=true` if the package is cached. No global Pi packages, keybinding files or settings are written by the installer. Rerun setup after editing the adapter. New task windows use the updated profile. Reattaching, respawning and `/reload` do not update an old pane's command line.

**Focus Pi and check for the INSERT or NORMAL badge and a preview hint before typing.** Without the adapter, including old panes and explicit native mode, Pi's normal Enter can submit immediately. Do not enable another prompt editor in the same Pi process. If an editor conflict is detected, input is blocked; Ctrl-D exits. To opt out, use `SOURCE_FIRST_NATIVE_PI=1 source-first --detach /another/checkout` for a **new** workspace. Extension load failures or Pi upgrades can change input behavior; verify on a disposable draft first.

### Pi tabs

Press `Esc` for Normal mode, then `Space t` with Pi focused. With Neovim focused, the same prefix controls editor tabs instead. The tmux bar above both panes still switches **tasks**.

| In Pi Normal mode | Action |
| --- | --- |
| `Space to` / `tn` / `tp` | Open a new chat / next / previous |
| `Space t1`–`t9` | Jump to a numbered chat |
| `Space t`, then `j/k`, `Enter` | Select a chat from the full list |
| `Space tr` / `te` | Resume a saved chat in this checkout / rename the selected tab |
| `Space tx` | Review what closing the tab would lose. Only `y` confirms. |

Each tab runs a separate Pi process. Switching keeps its draft, staged source, scroll position and model. A dot marks unsent work. Neovim sends new context to the **visible tab** only. Check the `To pi:…` line before sending. A background question does not take focus; the task bar shows urgent activity across tabs.

**All tabs edit the same checkout.** Use a separate task worktree for another writer. Closing a tab stops its Pi, not necessarily its children. Its messages, unsent draft and staged source come back when you resume that chat. Quit the last Pi normally. Close extra tabs before closing a single task window. Closing the whole project keeps them all. Keep the private `__sf_tabs_…` tmux sessions intact; raw tmux kill commands bypass the guards. If the tab menu is unavailable, check the pairing and reload the private tmux configuration as shown above.

**Reading the conversation:** a collapsed call shows the tool, its target and a disclosure marker. `Ctrl-O` or a click opens its output, and a failed call shows its error at once. Attached source folds to one line per item and opens the same way.

**Vim in chat:** press `Esc` to leave Insert mode, then `Space c` to read the conversation. This keeps your draft and undo history intact, even while Pi is working.

| In chat | Action |
| --- | --- |
| `hjkl`, `w/b/e`, `gg/G`, `[[/]]` | Move, jump to the start/end, or jump between messages |
| `/` or `?`, then Enter, `n/N` | Search shown text, then repeat forward/backward |
| `Ctrl-Alt-T` | Carry the current search into recorded tool results, even while typing. Enter opens a match. Esc backs out without unfolding calls or moving your place in chat. |
| `v/V`, then `y` (or `yy`) | Select characters/whole lines and yank; `yy` yanks the current line |
| Enter on a tool call | Open or close its output |
| `Esc` / `i` | Cancel a selection, go back to Normal, or go straight to Insert |

Yanks put plain text in the clipboard and in the Pi prompt register (`p` in prompt Normal mode). **↓ New below** means new output arrived without moving your cursor or selection. `G` jumps to it. In Pi's regular screen mode, `Space c` opens tmux copy mode instead. Use Vi motions, `Space` or `V` to select, `Enter` to copy to tmux's paste buffer, and `q` to leave.

**Pop-ups:** the preview, `/` commands, `@` paths, agents, tools, mentioned code and staged source open over the conversation. Commands and paths open just above the draft. Your draft and undo history stay in the prompt.

| Keys in the lead Pi prompt | Action |
| --- | --- |
| `Esc` / `i`, `a`, `A` | Dismiss suggestions first, then Normal / Insert. Repeated Esc does not interrupt a run. |
| `h j k l`, `w b`, `ciw`, `dd`, `u`, `v`, `y`, `p` | Vim motions, changes, undo, selection and paste. `p` pastes whichever is newer: the system clipboard, such as a yank in Neovim, or your last yank or delete here. These do not go to the system clipboard. |
| Insert `Enter` / native `Ctrl-J` | New line. With suggestions, Enter accepts a completion without sending. If a pane is below, `Ctrl-J` moves there; use `Ctrl-S Ctrl-J` to send the native key. |
| `/`, `@` | Commands and paths. Keep typing to filter; Enter completes the choice without submitting. |
| Insert `Ctrl-Y` | Send the draft and any staged source now, without preview or accepting a suggestion. During a run, this steers. |
| `Shift-Enter` or Normal `Enter` | Preview the expanded draft, including slash input and shell commands. |
| `Alt-Enter` | Review a follow-up during a run; regular submission when idle. |
| Preview `j/k`, `Ctrl-Y`, `Esc` | Scroll, send once, or return to editing. Repeated Enter does not confirm. Changes to text, recipient, model, effort or idle state invalidate confirmation. |
| `Ctrl-Q` or `F8` | Interrupt the lead in the prompt or review. Background children can keep running. Prefer F8 if the terminal intercepts Ctrl-Q. In dialogs use Esc to dismiss first. Native Ctrl-C still clears; double Ctrl-C can exit. |
| Normal `Space m` / `Space r` | Open Pi's model picker / pick an exact reasoning effort. Enter chooses; Esc cancels. Your draft stays in place. |
| `Ctrl-P` / `Shift-Tab` | Cycle models / reasoning effort. `Ctrl-S Ctrl-L` still opens the model picker. |
| `Ctrl-O`, `Ctrl-T`, `Ctrl-G` | Native tool output expansion, thinking visibility, external prompt editor. |
| `F7` | Inspect this lead and its children, without changing the draft or recipient. `F8` does nothing here, so it cannot be mistaken for stopping a child. |
| `F9` | [Open code Pi mentioned](#open-what-pi-mentions) in Neovim. |
| `F6` | Staged source: inspect or remove. |
| `Ctrl-Alt-T` or `/toolbox [filter]` | Filter recorded calls, results and tool inventory. Enter for details, Ctrl-U to clear, Esc to close. This does not change tools or permissions. |

Toolbox searches the current conversation branch in memory, not other sessions or external logs. It checks up to the first 64,000 characters of each recorded result, four million total, newest first. It marks partial searches and clipped excerpts. A match can combine metadata and result words, e.g. `read timeout`. Chat search itself stops at 5,000 matches.

The preview displays the prompt text before Pi processes commands, templates, skills or other extensions. It is not the final provider payload or a permission prompt. It guards keyboard submissions from this editor, not independent extension API calls. The adapter uses Pi's internal submit method to retain paste expansion and undo behavior; retest on upgrades. It disables pi-vim's Ex-to-Pi dispatch. Use native slash commands such as `/model`, `/thinking`, `/session`, `/tree` and `/hotkeys` via review. There is no automatic source attachment or child-agent routing.

Detaching preserves a live draft. **Exiting Pi keeps it for that conversation**, with its staged source, and gives it back once. Reopening Pi through the pane menu continues the task's latest conversation; `/resume` lets you choose another saved one, and `/new` starts a new one. A fresh task's first launch starts a new one.

## Follow concurrent work

- **Across projects:** `Ctrl-S f` opens the same list as `source-first --fleet`. Check the checkout path and task, not just the project name. The fleet picker puts tasks with a waiting or errored Pi first, even if it’s in a background tab. Enter switches to the task with its last active pane; it does not switch Pi tabs or send input. Esc cancels. The picker needs fzf; the list does not.
- **From source:** `Space pt` follows the paired lead in the Agents tab of [the drawer](#the-drawer). While visible, it samples again about two seconds after each reply and follows the selected entry across reordering. The time is the last observation. `r` refreshes now; `q` closes it. An unavailable lead never falls back to a different task.
- **From the Pi prompt:** `F7`, then `j/k` and Enter for details. Esc backs out, then closes. `r` refreshes. The panel shows the lead session, model, effort, active children and a bounded list of recent background outcomes. Foreground entries disappear when they finish. Labels, activity and goals depend on what the extension reports. A selected child is for inspection only. Close the panel before using interrupt or submit keys.
- **To delegate:** ask the intended lead explicitly. For example: “Use a read-only scout to trace this caller, and a reviewer to check the patch. Return file:line evidence. Do not edit.” A request is not a permission boundary. Use separate task worktrees for concurrent writers. For detailed transcripts, steering or stopping an individual run, use the installed `/subagents-fleet` and verify its target. Native `/intercom` remains separate. Availability depends on your extensions.

The task strip shows lead activity and `N active` for remaining fleet entries, even after the lead stops. In `--fleet`, `LEAD` and `ACTIVE` describe the visible Pi and its active entries. A separate label such as `parked tab working` reports background activity even when the visible lead is idle. The fleet and project pickers show it too. Each task reports one background state, in priority order: `waiting`, `error`, `working`. It is not a tab count.

In the picker, `? active` is unknown and `2+ active` is a lower bound. An entry may be a workflow coordinator, not just an individual child; do not treat this as a headcount. A tab reads `needs you` when its lead reported a blocking prompt during a run. For **other** projects that need attention, the bar shows an alert such as `!  web-app needs you` or `!  web-app error`; press `Ctrl-S f` to go there. The window title carries the same alert, followed by the project, task, open file and the lead's state: `!  web-app needs you  —  billing-api · retry · send.ts · working`. This is passive: no bell, notification text, automatic switch or automatic response. `working`, `waiting`, `done`, `error` and `stopped` describe Pi lifecycle events, not file safety or test results. A lead can finish while background children continue. Only prompts that emit Pi's UI events can signal waiting; native menus and shortcut dialogs may not. Inspect the lead when in doubt.

Child status uses the local pi-subagents v1 event bus (tested with 0.91.0). Only `ping` and untargeted `status` are requested; Source First does not scrape panes or read transcript files. Results are snapshots, not a process monitor. A dash in ACTIVE or “Child status unavailable” does **not** mean zero. Older panes, missing extensions, session mismatches and timeouts can limit telemetry. Only lead identity, a fixed state and a count are added to tmux for activity, not goals, tool arguments, conversation text or drafts. Child progress may include sensitive paths in the inspector itself.

## Activity history

The [fleet, Agents tab and `F7`](#follow-concurrent-work) show live state, with their own controls. **Activity history shows what Source First observed earlier, across projects, newest first.** It cannot focus, steer, stop or restart anything, and an old `working` row says nothing about now.

Open it with `Ctrl-S y` from any workspace pane, `Space ph` in Neovim or Pi Normal mode, or `source-first --timeline`. Times are UTC.

For example, after switching back to a project, press `/`, type its name and `check`, then press Enter. Inspect a result with Enter or compare it with disk using `v`. To find the preceding work, filter by the task instead. The short suffix after the task distinguishes projects with similar names; details show the full project identifier.

| In the timeline | Action |
| --- | --- |
| `j` / `k` or arrows | Move, or scroll the details |
| `/` | Filter by project, task, kind, state, tool, runner or reference. All words must match. Enter keeps the filter, Esc cancels the edit. |
| `Enter` | Inspect the selected row; press again to go back |
| `v` | Compare a saved check with the checkout you opened the timeline from. Moving, refreshing or closing cancels the comparison. It never reruns the check. |
| `r` | Refresh. The list does not update itself. |
| `Esc` / `q` | Close. In details, `Esc` goes back first. |

From a terminal:

```sh
source-first --history                      # newest 100 observations
source-first --history --here --kind check  # checks for this checkout and task
source-first --history --compare            # this checkout's saved checks against disk now
source-first --history status
source-first --history off                  # stop new writes, keep history; `on` resumes
source-first --history clear --yes          # delete activity history only
source-first --history --help               # also --limit and --json
```

**Read it as observations, not ground truth.**

- Recording is on by default in paired Source First workspaces, for newly observed events only. Nothing is backfilled or replayed.
- Look for lead state changes, child reports, tool holds and releases, results of `edit`, `write`, `bash` and `apply_patch`, published review checkpoints and local check outcomes. A tool returning is not proof of a file change.
- Recording is best effort. Older panes, missing extensions, clipped reports and storage problems leave gaps. A missing row proves nothing. Pi reports active children and background outcomes with different identifiers, so their references cannot be joined. A child that stops appearing has not necessarily finished.
- A check row is the outcome at completion. To claim a pass now, verify the current files. `v` and `--compare` report `matched`, `stale` or `unverified` (`v` can also say `other checkout`), with the same coverage limits as [local checks](#review-and-manual-edits).
- A row does not say who wrote a change. Git holds the review checkpoints; history only refers to one by ID, and it may since have been replaced or removed.

**Storage and privacy:** a private `bun:sqlite` database under `$XDG_STATE_HOME/source-first/history/` (default `~/.local/state/source-first/history/`). It keeps a sanitized project label with a hash, task name, timestamps, counts, states, opaque IDs and references (which can include the Pi session and entry), runner or tool category and an evidence digest. It does not keep commands, arguments, output, source, paths, prompts, goals or file names. Project labels and task names can still be revealing.

Reads are limited to the newest 5,000 observations from the last 30 days. Older ones are pruned when something is written, so with recording off they stay on disk until you clear. Clearing does not touch Pi conversations, review checkpoints or snapshots.

## When something goes wrong

If Pi stops responding, a tab vanishes or `Space pa` times out, ask Pi: “Pi froze about five minutes ago. Investigate, but change nothing.” Source First gives its own Pi a skill for this. If that Pi is the one that is stuck, use another tab or a terminal:

```sh
source-first --diagnose                     # the last 15 minutes; also --since 2h, --here, --json
source-first --explain bridge.timeout       # meaning, likely causes, source file and next check
source-first --logs --op a7c93e21           # one action through Neovim and Pi
source-first --logs --since 1h --level warn # also --component, --code, --limit and --json
source-first --logs status                  # also on, off and clear --yes
```

The report lists problems first, then what never finished, what runs now and a short timeline. It asks each running Pi and Neovim for a sign of life, because a frozen program cannot log that it is frozen. This sends no message and changes nothing.

- **UNKNOWN means unknown.** A period without entries is not an all-clear. A program that started before logging was added has no log, and the report says so.
- **A timeout is not proof that nothing happened.** Pi can still carry out the request later. Look for `bridge.received` with the same op.
- `provider.responded` only means that the request was accepted, often by a local proxy. The model has started at `provider.output`. A model can also think for a while without sending anything.
- A warning that is over within five seconds is a NOTE, not a problem. One that lasted longer says when it recovered.
- Logs cannot say why a process was killed, or name the plugin behind a slow editor. `pi.paused` and `editor.paused` tell how long it did nothing and how much processor time it used. If several programs pause together, the computer slept or was overloaded.
- Logging is best effort and never holds up your work. If entries are lost, the next one says how many. After a full disk or a crash, a cut-off line is skipped and counted.

**Privacy:** entries have a time, a [code](core/log-codes.ts), durations, HTTP status numbers, random IDs, process IDs, short hashes of the checkout and pair, and fixed words such as `bash` or `model`. There is no field for text, so prompts, source, commands, file and task names, model names and error messages cannot get in. The reader rejects anything else it finds in a log file. The report itself shows the task names of open windows.

**Storage:** one owner-only file per process and day in `$XDG_STATE_HOME/source-first/logs/` (default `~/.local/state/source-first/logs/`), up to 1 MB each and 20 MB in total. Files are removed seven days after their last entry, when a Source First program next starts. Only paired workspaces and failed launches are logged. This is separate from [activity history](#activity-history), with its own `off` and `clear`.

## Share source with the lead

Use a **new task or project window** after installing the current adapter. Both panes must have launched together with a pair ID. Existing windows stay untouched. For example, in a Git repository with a commit, use `source-first --task context-demo .` for a separate worktree at HEAD. It will not include uncommitted edits from the original checkout.

| From Neovim | Action |
| --- | --- |
| `Space pa` | Stage the current line or exact Visual selection from memory. Modified buffers are marked unsaved. |
| `Space pb` | Stage the relative path only. No file contents. |
| `Space pl` | Stage the path and cursor line number only. |
| `Space pa` in a patch view | Stage the hunk under the cursor, or the lines you selected with `V`. On the heading lines it stages the whole patch. |
| `Space pb` in a patch or the changes list | Stage that file's path. |
| `Space pm` / `Space pe` | Choose the model / effort for the paired conversation, without leaving the source. |
| `Space pn` / `Space pD` | Open or hide / discard [this task's plan](#plan-a-big-task). |
| `Space pr` / `Space pR` | Stage one step / all of the plan. |
| `Space pi` | Explicitly focus the paired Pi. Use `Ctrl-H/J/K/L` to return toward the source pane. |

Try `V j j` → `Space pa`. The cursor, selection, registers and disk file stay put. Pi shows a staged count beside the untouched draft. **No message is sent.** Check the task and session suffix in Neovim's acknowledgement against Pi's review screen. In Pi:

1. Use `F6` to inspect the list, `j/k` to select, `d` to remove one, `Esc` to close.
2. Type a question. `Shift-Enter` previews the combined text, or `Alt-Enter` previews a follow-up. Scroll with `j/k`; cancel with `Esc`; send with `Ctrl-Y`. If you already know what is staged, Insert `Ctrl-Y` sends without preview.
3. Unsubmitted snapshots are independent of the prompt text. Clearing or changing the prompt doesn't clear them. Remove them before running slash or shell commands. Once confirmed, the combined text belongs to Pi's normal history or queue. Removing a staged item cannot recall a sent message.

Snapshots are frozen at capture time, not linked to later buffer changes. Path and line references describe the file on disk, which can differ from the buffer. Review sensitive content before sharing. Up to eight distinct items, 32 KiB per selection and 64 KiB total. Only named buffers inside the paired checkout are supported. Attachments are in memory only until confirmed; switching Pi sessions, navigating its conversation tree, reloading or exiting clears them. Switching **tmux** tasks leaves each live conversation intact.

**Patches** arrive as a `diff` block labelled with what they compare, such as `send.ts:9–14 (HEAD → disk)`. They contain exactly what the view shows, as it was when you opened or refreshed it. Line numbers belong to the right-hand side.

**Model and effort** apply only to the conversation that supplied the list. If a different Pi tab or session is visible when you choose, nothing changes. Reopen the list in the intended conversation. If Neovim asks for a restart, save your buffers, quit with `:qa`, then press `Ctrl-S r` in the source pane.

As with Pi’s `Ctrl-S Ctrl-L` and `Shift-Tab`, your saved defaults, other tasks and running subagents keep their settings. A new model can bring its own effort level, which the acknowledgement shows. If Pi is working, the change applies from its next request. It is refused while a review, tray or menu is open in Pi.

The bridge uses an owner-only Unix socket directory and checks the tmux roles, live pane IDs and PIDs, checkout, task, pair ID and session registration. It never types into a terminal, changes focus during staging or writes snippets to a staging file. It refuses an ambiguous, disconnected or mismatched pair and won't stage during review or a blocking dialog. Check the tray before retrying a timed-out request. This is local routing, not isolation from other processes running under your account. There is no fallback to another Pi, a child agent or the clipboard.

## Plan a big task

`Space pn` opens this task's plan: one Markdown page for work that is too big for one prompt. Press it again to hide the plan. `Space pD` throws it away when the work is done.

- It opens in its own Neovim tab, so your splits stay as they are. Hiding it returns you to the tab you came from. If it is already open in another tab, the key takes you there. A new plan starts with one empty step to fill in: its result, how you know that it is done, and what it leaves out.
- **It saves itself** about two seconds after a change, and when you hide it, quit, close the project or press `Ctrl-S R`. `:qa!` keeps it too. It comes back with the project, also after a crash.
- **It is never in your repository.** It is a private file, `plan.md`, in the task's folder under `$XDG_STATE_HOME/source-first/restore/`. Each task has its own.
- **Discard asks first and cannot be undone.** It deletes the file and leaves no recovery or undo file. Text that you yanked stays in the clipboard and the registers, and what you sent to Pi stays in its conversation.

### Let Pi help you plan

Type `/steps` and what you want in Pi, such as `/steps Vim motions in the terminal`. Without words it uses the conversation so far; you can also just ask Pi to turn it into a plan.

1. **Pi reads the code, then asks.** [You choose from its options](#answer-the-questions).
2. **It shows a [summary](#change-an-answer-and-read-the-summary)**: your answers, what Pi decided, and what waits. You accept it before Pi writes the steps.
3. **It proposes small steps**: one result, one check and one change to review each. Only the next phase is split, into ten steps at most. Later phases and open questions get a line each under `## Later`.
4. **`Space pn` shows the proposal** as it would be in your plan. `a` adds it, `x` declines it, `Esc` leaves it for later. Until `a`, nothing in your plan changes, and `u` takes it back. No step starts.

#### Answer the questions

One question at a time stands above Pi's prompt. Each option says what you get and what it costs. Pi's suggestion is below the options, with its reason. **A key only chooses. `Enter` answers.**

| Key | Action |
| --- | --- |
| `Enter` on an empty prompt, or `Space pq` | Open the question. A new question never takes your keys. |
| `1`–`4`, `j` / `k` | Choose an option. If you can choose more than one, a number or `x` marks it. |
| `?` | Get more explanation: of the option that you chose, or of the question if you chose none. Pi writes it in the chat above the panel, then the question comes back with your choices. This is not an answer. |
| `o` | Write your own answer, or ask something back. `Enter` keeps the text, the next `Enter` answers. |
| `d` / `e` | Let Pi decide this question / end the questions |
| `i` | Write a note on what you chose |
| `h` / `l` | The question before / after, also of earlier rounds. `Esc` goes back to the open question. |
| `Esc` | Put the question aside. One row stays. Your draft and your choices stay too. |

- **The first row shows how far you are:** `✓━━✓━━◆━━○┄┄◌` is two questions with an answer, this one, one that is left, and one that Pi expects to ask. Nobody knows that last number for certain, so it is dashed. With several questions, a row names each one that is left. In a long interview, `✓9` is nine answers.
- Pi waits without a time limit, and its tab says `needs you`. If you send a message instead, Pi replies first and then asks again.
- **Pi investigates first, and each question comes from facts in your source.** The panel shows them with their file and line. A fact is rejected if Pi did not read that line in this conversation, or if the line changed since. This proves that Pi saw the line, not that it understood it.
- Pi writes questions and plans in simple technical English: short sentences, one idea in each. A question that is too long, praises an option or asks two things is sent back to Pi.
- **Open questions and an open summary survive** `F8`, a reload, a crash and closing the project, with your answers, marks, notes and half-typed text. They are in the panel when you open that conversation again. After a crash, `Ctrl-S R` opens it in the exited pane; `Ctrl-S r` can start a new conversation there. Nothing was sent meanwhile; your last answer goes to Pi as a message and starts it again. `/steps` without words also opens them.
- If a cited line changed while a question waited, the panel says so, and Pi is told to read it again.
- **To leave them**, send any other message. Pi does what it says, and asks again only if you go on planning. `/steps` with words starts a new interview. Another branch in `/tree` also clears them.
- They are a private file beside the plan, one for each conversation. It goes when the steps are proposed or you discard the plan.

#### Change an answer, and read the summary

**To change an answer**, open it with `h` while a question or the summary waits, choose, and press `Enter`. Your old answer is marked. Nothing is lost: answers that build on it get `?` and `to check`. Pi keeps each one, asks it again, or marks it `⊖ not needed`, and it cannot continue before it has done so. Questions that were still open go away, and Pi asks only those that it still needs. Which answers build on another is what Pi says; it also gets the list of all later answers.

**The summary** comes after the last question, or when you end the questions with `e`.

| Key | Action |
| --- | --- |
| `j` / `k`, then `Enter` | Open an answer or a decision to change it. A chosen decision shows Pi's reason. |
| `p`, then `Enter` | Accept it. Pi proposes the steps, and starts none. |
| `o` | Write what is missing or wrong. Pi corrects it and shows the summary again. |

Your answers in the summary are the ones that you gave, not Pi's account of them. A question that you let Pi decide must be there with its decision. Until you accept, `plan_propose` is refused.

#### Good to know

- A proposal with a step that has no result or check, or that says only “works correctly”, is sent back to Pi. Whether a step is small and clear enough is for you to judge.
- **To split a step that is too big**, or to plan the next phase, stage the plan with `Space pR` and ask. New steps come after your last one, or take the place of the step that they split. The rest stays as you wrote it.
- The latest proposal of the task counts, whichever Pi tab it came from. It is a private file beside the plan, and goes when you answer or discard.
- The planning guide is a [skill](pi/skills/source-first-plan/SKILL.md) that Pi reads only when you plan. It writes no plan or rule files into your repository. A separate read-only mode of Pi, such as a `/plan` command, can also turn off the tool that proposes steps.

### Hand it over, one step at a time

Pi does not see the plan by itself:

| In the plan | Action |
| --- | --- |
| `Space pr` | Stage **the step under the cursor**, with the plan's title and objective: everything above the first step. No other step is included. |
| `Space pR` | Stage the whole plan, to discuss it. Works from any buffer. |

A step is a heading with a number, such as `## 1.1 Retry failed refunds`, up to the next heading of its size. Use a heading without a number, such as `## Later`, for what you have not split up yet.

- **Nothing is sent.** In Pi, `Shift-Enter` previews exactly what it will get, `Alt-Enter` does so for a follow-up while Pi works, and `F6` removes a staged step. One added line tells Pi to do only this step, report on it and stop.
- **A step needs a name, a `Result:` and a `Done when:`** before it can be staged. `Not included:` and `Notes:`, for files and decisions that the work needs, are optional.
- The copy is frozen, so go on writing. If you stage a step again before sending it, the new text takes the place of the old.
- Staged plan text is not kept when Pi exits or reloads. Stage it again. Discarding the plan does not take a staged step out of an open Pi; use `F6`.

**Beside each step you see how far it is and how long it took**, for example `✓ done · 18m  retry tests pass, 6 of 6`. The bar above the plan sums it up: `3/8 done · 1.4 working 25m · last report 6m ago`. `K` shows the whole report on the step under the cursor; press `K` again to go into it, for example to yank it.

| Beside a step | Meaning |
| --- | --- |
| `working` | Pi has it. A step that waits in the queue shows nothing yet. |
| `done` | Pi says that the check passed, and what it showed. Nothing else counts as done. |
| `too big` / `blocked` | Pi stopped: the note has smaller steps, or what it needs from you. |
| `no report` | Pi answered and stopped without a report. Read its answer. |
| `stopped` | You stopped it, or that Pi exited. |
| `stale` | You changed the step after you handed it over. Stage it again if it needs more work. |

- **Time runs from when Pi gets the step until it reports**, including its agents and your answers to its questions during the run. Time in the queue and after a stop does not count. Steps that you send together run at the same time.
- Reports are drawn, never written into the plan: they do not touch your text, cursor or undo. Moving or renumbering a step keeps its result.
- Only the conversation that got the step can report on it, also from a Pi tab that you left. Its agents report to that Pi, not to the plan. Times and notes are private files beside the plan, and go when you discard it.

## Open what Pi mentions

- **From Pi:** `F9` lists the files and lines in its latest replies, its own edits and its subagents' findings. `j/k` choose, `Enter` opens one in the paired Neovim and moves you there, `Esc` closes. Your draft stays as it was.
- **From Neovim:** `Space po` shows the same list with a preview.
- `Ctrl-O` returns to where you were reading. Unsaved changes in the current file are kept.

Only existing files inside this checkout are listed. A bare name such as `charges.ts:34` counts if exactly one file matches. The list covers the last three exchanges, up to 40 places. Line numbers are Pi's: later edits can have moved the code. Nothing opens by itself.

Both programs must be from the same task window and this version. If Pi asks you to restart Neovim, use `:qa`, then `Ctrl-S r`.

## Watch edits land

When a file you are reading changes on disk, the line under your cursor stays on the same row, even if code was added above it or the line was rewritten. Other splits and lowercase marks follow too.

New and changed lines are tinted green, and the bar above counts them. `]e` and `[e` jump between them. `Esc` in that file, or saving it, marks them as seen. They cover changes since you last did so, from **any** program. For a comparison across files, use `Space gd`. Files over 20,000 lines or 2 MB refresh without this. A file with unsaved changes is never refreshed.

## Source navigation

Run `source-first --setup-editor` once per machine if `source-first --doctor` reports a missing runtime. This copies the **local** plugins listed in `nvim/editor-lock.json` at those exact commits (about 80 MB), plus their compiled parts and matching Tree-sitter parsers. The installer expects trusted checkouts under `~/.local/share/nvim/lazy` (or run `source-first --setup-editor --cache PATH`). It does not fetch missing packages or update the daily profile. lazy.nvim only loads this copy: `:Lazy` is for looking, and installing, updating and checking are switched off. To move to newer plugins, update your daily profile, copy the commits you want into the lock and rerun setup. Without a snapshot the file browser and ordinary Vim editing remain available.

**Existing windows:** save any open buffers and quit only the Source First Neovim with `:qa`, then use `Ctrl-S r` in that exited pane. Leave Pi running. New windows use the runtime immediately. To check the current file, run `:SourceHealth`.

| Normal-mode keys | Action |
| --- | --- |
| `Space sf` / `Space sg` / `Space sw` | Find files / live grep / search word under cursor |
| `Space Space` / `Space /` | Switch buffers / fuzzy search current buffer |
| `Space sr` / `Space sk` / `Space sh` | Resume picker / find shortcut / search help |
| `gd` or `grd` / `grr` / `Ctrl-O` | Definition / references / jump back |
| `gri` / `grt` / `K` | Implementation / type definition / hover |
| `gO` / `gW` | Document / workspace symbols |
| `Space ci` / `Space co` | Incoming callers / outgoing calls (when the server supports call hierarchy) |
| `[d` / `]d` / `Space d` | Previous / next diagnostic / details |
| `Space sd` / `Space q` | Search diagnostics / current buffer location list |
| `grn` / `gra` / `Space f` | Rename / code action / format |
| `grv` / `grD` / `Space ih` | Definition in a split / declaration / toggle inlay hints |
| `Space s.` / `Space s/` / `Space st` | Recent files here / search open files / TODO comments |

Pickers use Enter to select and Esc to cancel. File and text search use ripgrep, include hidden files, exclude Git metadata and respect ignore rules. In Insert mode, completion appears as you type or with `Ctrl-Space`; select with `Ctrl-N`/`Ctrl-P` and accept with `Ctrl-Y`. **Files are formatted when you save**, except C and C++. `:FormatOnSave off` stops that for the session, which avoids noisy diffs where a project uses another style. Symbol navigation, completion, formatting and edits depend on the server's capabilities; rename and code actions can edit multiple files.

Language servers are resolved from PATH or the existing Mason binaries (`SOURCE_FIRST_MASON_BIN` overrides the fallback). These executables are shared; their versions are not pinned by the plugin lock. Enabled when available: TypeScript/JavaScript, Python, Lua, Rust, C/C++, Svelte, Java (JDTLS with Java 21+, per-root cache), Dart and TeX. Svelte cross-language symbols may need the project's TypeScript plugin. Rust uses the workspace toolchain and Clippy. Use trusted repositories: servers may run project code. 

### Files

| In the tree | Action |
| --- | --- |
| `Enter` or `l` / `v` | Open / open in a split |
| `h` | Close the folder |
| `a` / `r` / `d` | Create / rename / delete, with confirmation |
| `x` / `c` / `p` | Cut / copy / paste |
| `H` / `I` / `f` | Toggle dotfiles / ignored files / filter by name |
| `?` | All tree keys |

`Space E` finds the current file. Marks on the right: `M` changed, `S` staged, `+` new, `D` deleted, `!` conflict, `●` unsaved, plus the worst diagnostic. The tree follows files written by agents.

### Splits, tabs and languages

| Keys | Action |
| --- | --- |
| `Space ww` | Write, unless the file changed on disk |
| `Space wv` / `ws` / `wx` / `wo` | Split right / below / close / keep only this one |
| `Space to` / `tn` / `tp` / `tx` / `t1`–`t9` | Tabs: open / next / previous / close / go to |
| `Space R…` | Rust: run, test, clippy, build, debug (`F5`, `F9`–`F11` while debugging) |
| `Space J…` / `Space F…` | Java refactoring and tests / Flutter |
| `Space j…` | Jupyter cells (`# %%`) and `.ipynb` files, through the daily profile's Python host |
| `Space t…` in TeX / `Space m…` | VimTeX / Markdown preview |
| `Space a…` | Claude Code in a Neovim split, separate from the paired Pi |
| `:DBUI` / `:Mason` | Databases / shared language tools |

The Rust, notebook and Java helpers are links to the daily profile's files, so there is one copy to edit. Differences from the daily profile: `Space gd` opens the live changes drawer and `Space gD` Diffview; `Space ww` writes; `Space p` talks to the paired Pi instead of opening one inside Neovim.

## The drawer

References, changes, agents and checks share one drawer along the bottom. Changes previews the selected change above the list. `Ctrl-K` returns to your own buffer without closing the drawer.

| Keys | Action |
| --- | --- |
| `grr` | **References:** everywhere the name under the cursor is used, with the calling function. Imports come last. |
| `Space gd` / `Space pt` / `Space gt` | **Changes** / **Agents** / **Checks** |
| `Space gw` | [Other worktrees](#work-in-other-worktrees), one step above Changes |
| `Tab` / `Shift-Tab` | Next / previous tab. A click works too. |
| `Enter` / `o` in references | Open it and close the drawer / show it above and keep the list |
| `Esc` or `q` | Back from a patch, otherwise close |
| `Ctrl-K` | Move up to the source and leave the drawer open |

The bottom bar shows the keys for the current tab. References are a snapshot: `r` asks again, from the same name even if edits moved it. They need a language server; `Space sw` searches for the word without one, and `Space sR` shows references in a picker with a preview. If you leave before an answer arrives, it waits in its tab and never moves you.

## Review and manual edits

**`Space gd` shows one row per change.** Read removed lines in red above new lines in green. Use `j` / `k` or `]h` / `[h` to walk forward or back across files, `Ctrl-D` / `Ctrl-U` to scroll the preview, `Enter` to open the actual file at the change, or `Esc` to return to your previous view. `Ctrl-O` jumps back after opening.

**`S` cycles available comparisons** and remembers your choice. All include non-ignored new files and edits by **any** writer, not unsaved buffers. The initial choice is the first available scope:

1. **Since review checkpoint** stays put through new questions, commits and restarts. In Changes, `P` pins the displayed **Since your message** baseline so you can ask a follow-up without losing that comparison. `A` sets or advances the checkpoint to **disk now**, not to the frozen preview. Both ask first, default to Cancel, and never approve, stage or write source files.
2. **Since your message** compares saved files just before the message that started the latest run with disk now, even if committed.
3. **Uncommitted** compares HEAD to disk. If only the index version differs from HEAD, that row says `staged only`.

`●` marks an unsaved draft; `!` marks a Git conflict. A checkpoint retains a private Git pack of the saved tree, including unchanged files, outside the repository under `$XDG_STATE_HOME/source-first/reviews/` (default `~/.local/state/source-first/reviews/`). One per canonical checkout path, retained until replaced or removed. Treat it like your source. Moving the project changes the key. Capture is not atomic; it has a 20-second budget and a 256 MiB pack limit.

| Neovim | Action |
| --- | --- |
| `Space gd` | Open Changes in [the drawer](#the-drawer). `r` refreshes the frozen list. `Space pa` stages just the selected change for Pi; `Space pb` stages its path. |
| `Space gv` / `Space gu` | Current file: HEAD to disk / disk to unsaved draft. |
| `Space gD` / `Space gH` / `Space gc` | Diffview / history of this file / close it. |
| `Space gb` / `Space gl` / `Space gn` | Toggle line blame (off by default) / Lazygit / Neogit. Lazygit and Neogit can change Git. |
| `[h` / `]h` / `Space gh` | Previous / next hunk / hunk preview, using the pinned Gitsigns runtime. |
| Inside Changes: `v` / `s` / `w` / `b` | Overall patch / staged / unstaged / unsaved. **These only view changes**; they never stage, write or reset. |
| `Enter` / `r` / `q` or `Esc` | Open source / refresh / go back or close. Patch views are frozen snapshots; `[h` and `]h` jump between hunks. |
| `Space gt` | The last explicit local check, test by test. `Enter` opens a test or a file named in the output, `R` runs the command again, `c` edits it, `r` compares the files with what was tested. |

The status line tracks uncommitted and unsaved work separately. The preview is read-only; it never loads the file or changes your quickfix or location lists. Deleted files show their old text. The comparison skips untracked files over 2 MiB and all untracked files if there are more than 5,000. Oversized patches are marked truncated; draft comparison supports regular UTF-8 files up to 2 MiB with Unix or DOS line endings.

**Taking over and handing back:**

The drawer and both prompts show the visible Pi tab’s name. If you see `name not reported`, the paired Pi is using an older adapter. Run `source-first --setup-pi` and open a new task window; reattaching won’t upgrade an existing Pi.

1. In `Space pt`, press `T`. Check the conversation against Pi’s `To pi:…` line, plus the task and session suffix. A renamed tab can be `pi:tests` in task `main`. If the target changes, refresh with `r` and check again. Confirm to block **new model tool calls on that lead only**. Wait for **Lead tools held**. A request, timeout or missing status is not confirmation. No message is sent. The hold ends on handback, adapter reload, session replacement or exit.
2. Check remaining activity. **This is not a lock.** Already admitted tools, child runs, external jobs, user shell commands and other sessions can still write. `F8` in Pi interrupts the lead, not independent background runs. Use `/subagents-fleet` to inspect and explicitly stop a run if necessary. Never infer safety from a zero count.
3. Edit normally. Compare disk with your draft using `Space gu`, then use `Space ww`. This refuses to overwrite a file whose identity, size or timestamps changed. Resolve both versions deliberately. Native Ex writes retain their own semantics.
4. When the lead and its queue are idle, use `H` in Agents and confirm to allow new calls again. Nothing is restarted or replayed. Use `Space pa` and send instructions separately if you want Pi to continue.

**Local checks:** in a trusted checkout, press `c` in the Checks tab or run e.g. `:SourceCheck npm test -- send.test.ts`. This executes exactly the program and space-separated arguments you enter, without shell expansion. Escape spaces in a single argument with a backslash. No commands run automatically. Use non-interactive, finite checks; the runner requests termination after 120 seconds and bounds captured output. Closing the drawer does not stop a check. Only the most recent invocation in this editor is retained. The exit code is not proof that tests ran or that the whole suite passed.

**The test list** is read from what the runner printed, failures first. Node, Jest, Vitest, pytest, unittest, Cargo, Go and TAP output is recognised; from Dart and Flutter, only failures. Some runners print names only when asked, such as `pytest -v` or `jest --verbose`. The runner's own totals and the exit status are shown beside the list: if they disagree with it, believe them. A run that exits with an error is never summarised as passed. `Enter` on a test searches this checkout for its name and opens the likeliest match, preferring test files. Orange means the files have changed since the run, or could not be compared.

Evidence is for **disk only**, not unsaved buffers or Pi's reported tests. Explicit checks fingerprint the checkout before and after execution; opening or refreshing Checks compares it again. This reads tracked files, the index and non-ignored untracked files. The status line and Checks tab show `checking…`, `STALE` or `unverified` instead of treating an old pass as current. Writes and visible Git status polls can invalidate a match. Automatic rechecks compare files only, after 750 ms and at most once per ten seconds per run. Monitoring is bounded to 2,048 tracked files (1 MiB of names) and 256 dirty rows; larger or uncertain states stay unverified. `r` compares; only `R` or an explicit command runs the program. Ignored files, external dependencies, environment changes and transient changes between snapshots are not covered. The scan is not atomic. Unsupported or oversized snapshots show historical results only. No check writes to the Git index on the runner's behalf; the program you choose can modify real files.

### Work in other worktrees

A window shows one checkout, but an agent can work in several. If it made worktrees of its own and committed there, this checkout is still clean. So the status line then says `clean here · changes in 3 worktrees`, and `Space gd` with nothing to show opens the list of worktrees by itself. `Space gw` opens it any time, also from Pi's Normal mode; `W` goes there from your own changes.

| Key | In the worktree list |
| --- | --- |
| `Enter` | Show what that worktree changed, over your source. Your file, cursor and scroll stay as they are. |
| `S` | In a worktree: only its own stage, everything since the default branch, or only what is not committed. |
| `Enter` on a change | Its patch, read only. Removed lines can be selected here. |
| `v` / `V`, then `y` | Select any text and yank it to the clipboard. A mouse drag works too. `w`, `b`, `yy` and `yiW` are Vim's own here. |
| `}` / `{` | To the details below the list, such as the folder / back to the row. |
| `Ctrl-K` | In a worktree's changes: into the code above, to search, select and yank. `Esc` returns to the list; `Ctrl-K` again shows your own file. |
| `Esc` / `r` | One step back / read again. |

- **Stacked branches** are shown under the branch they contain, and count only their own commits. After a rebase of the lower branch the upper one no longer contains it, so it is compared with the default branch.
- **Changed since your message** covers commits and files by anyone, not only this Pi. `Pi edited` and `Pi ran` come from this window's Pi, with the latest time: an edit has an exact path, a command only says where it started. The details give both.
- **not on origin** is what this repository knows since its last fetch or push. The time is below the list. Nothing is fetched for you.
- `?` is unknown, never zero. A missing folder is listed as missing; its branch may still have the commits.
- The comparison starts at the remote's default branch, otherwise `main` or `master`. `:SourceBase develop` chooses another one for this project, `:SourceBase` alone goes back.
- This only shows worktrees. It does not open, create or remove them, and source from another worktree cannot be staged for this Pi. To work in one, open its folder with `source-first PATH`.

**Above Pi's prompt** a second row appears once the agent has worked somewhere else: `ran in feat/retry-metrics, edited in feat/retry-get`, above `Pi in wip/refunds`. The latest place comes first. The lower row stays important: `@` paths, staged source and commands without `cd` still start there. The row covers this conversation's own calls, also those inside scripts, but not background agents, other Pi tabs or commands that only mention a path. The Neovim list still finds that work, because it asks Git. The row goes after a run that edits only here.

## Projects and tasks

Run `source-first --doctor` to see the discovered binaries. Both project/session pickers use fzf (tested with 0.67 and 0.70; older than 0.63 lacks the footer). The best match comes first and Enter opens it, unless you moved to another row. `Ctrl-E` includes recent Git roots; `Ctrl-S s` lists only open sessions and never creates one. Both use the reference's mauve-bordered modal, title strip, search field, two-line rows, activity column and keyboard footer. Rows show real task names and checkout paths; waiting/working/done labels reflect verified Pi telemetry, not review approval. Unavailable telemetry is explicit. The live list is a snapshot taken when opened. Escape cancels, Enter chooses; switching preserves the destination's active task and pane.

**`Ctrl-X` in the session list closes the selected session** and stays in the list. If anything is still running there, it first lists the programs that would stop and anything that cannot come back. Only `y` goes ahead. The warning includes active children even after their lead finishes, and marks unknown counts separately. Closing Pi may leave those jobs running. If the warnings do not fit, enlarge the terminal and reopen the confirmation. Resizing cancels a pending confirmation. An exited session closes at once. Closing the session you are in moves its windows to another open one.

### Close and come back

**Open a closed project again and it shows what it showed before.** Nothing needs saving first.

| Comes back | Does not |
|---|---|
| Neovim: tabs, splits, files, cursor lines, the file tree and **unsaved edits** | Undo steps of unsaved edits, open lists and pop-ups |
| Pi: every tab with its conversation and name, unsent drafts and staged source | A running answer or tool call. Pi does not continue by itself |
| Task windows, shell panes in their folders, Lazygit and the pane sizes | What a shell or command printed. A command is not run again; its pane is a shell |

- It also works after a crash or a restart of the computer. Edits and the layout are noted about two seconds after a change. A Pi draft needs a normal close, exit or shutdown.
- [`Ctrl-S R`](#load-a-new-version) reloads Neovim and Pi in place. `:qa` and then `Ctrl-S r` restarts only Neovim, with the same files. `:qa!` throws unsaved edits away for good.
- If a file changed on disk while the project was closed, your edit still comes back, marked **changed on disk**. `Space gu` compares, and `Space ww` does not overwrite it unasked.
- Opening one task with `--task` brings back that task only. A managed worktree that you removed is skipped.
- pi-subagents may resume **its own workflows** that closing interrupted in the last 24 hours. Its `autoResume` setting turns that off.
- Restore files have no automatic expiry. New layout and editor snapshots replace old ones. Pi removes an unsent-draft file when it loads that draft again. A project you never reopen can keep restore data indefinitely.
- To start empty, use `/new` in Pi and `:%bd` in Neovim, or delete the project's entries in `$XDG_STATE_HOME/source-first/restore/` while it is closed. These private files hold unsaved text, unsent drafts and [plans](#plan-a-big-task). Deleting them does not delete Pi's separate conversation history under `source-first/pi/`.
- Windows opened before this feature cannot keep their files or drafts. The close warning says so.

### Load a new version

**`Ctrl-S R` reloads the tmux config and restarts Neovim and Pi in this task window.** Use it after you change or update the configuration, a plugin, an extension, Pi or Neovim. If your tmux server does not have the key yet, open a shell pane in the task and run `source-first --reload` once.

- The state covered by session restore comes back in the same panes. Shell panes and Lazygit are not touched.
- **A Pi that is working, runs your `!` command, has reported active children or needs your answer is left alone.** It reloads when it reports idle, for up to two hours. MCP servers do not hold it up; they start again with Pi.
- `/reload` in Pi loads the same version of Source First again. Only `Ctrl-S R`, or a restart of that Pi, loads a newer one.
- Neovim stays open if it is running a check or a terminal, or if it cannot restore an unsaved edit. Fix the issue and press the key again.
- An outdated Pi prompt is brought up to date first, without a download. Neovim plugins still need `source-first --setup-editor`.
- It reloads this window only. Press it in each task window that you want to update. tmux settings apply everywhere at once. A setting that was **removed** from `tmux.conf` stays until the last project is closed.
- A Neovim or Pi from before this feature is only replaced if it has nothing to lose. The message says what to do.

`Ctrl-S w` remains the native tmux-tree fallback without fzf. If zoxide is installed, it includes existing Git roots from `zoxide query -l`, deduplicating visits to subdirectories. Nothing is cloned or launched until you select a project. Use the full path on the command line for a project not listed. The popup bindings require `source-first` on the private tmux server's PATH.

Each project is one tmux session. A task is one persistent window with its own Neovim and Pi processes and optional utility panes. The project can also have standalone shell, Lazygit or Command windows, created through `Ctrl-S o`. Switching back restores its active pane and live draft while those processes are running. Multiple clients attached to the same tmux session share its active window. A project launch without a task resumes the current window. If the first launch specifies a task, only that task starts. Request `main` to open the original directory.

- `main` means **the original checkout**, regardless of the name of its Git branch. Use it to work with existing local changes. Non-Git directories can use only main.
- Other names must start with a lowercase letter and contain at most 32 lowercase letters, digits, underscores or hyphens. The first use creates a branch `sf/<checkout-key>/<task>` and a Git worktree in `$XDG_STATE_HOME/source-first/worktrees/<project>/<task>` (default state home: `~/.local/state`). This is a real Git operation. It starts at the original checkout's **committed HEAD**. It does not copy staged, unstaged, untracked or unsaved work, even when invoked from another task.
- Reusing the name or launching from a managed worktree opens that task. Closing a window does not remove the worktree. Reopen with the same name. If the branch or registration is unexpected, inspect `git worktree list` before continuing. No automatic resets, merges, branch deletion or pruning. After integrating changes, save and exit both panes before manually removing an unused clean worktree with `git worktree remove <path>`.
- The picker operates on verified client and window IDs. The checkout fingerprint and task name identify the workspace; window numbers are only for navigation. `--detach` creates missing windows without selecting them.

## Isolation

- The launcher resolves the checkout root (or the directory outside Git). Independently created Git worktrees have their own project sessions; only Source First's managed task worktrees are grouped with their owner.
- State lives under `${XDG_STATE_HOME:-$HOME/.local/state}/source-first`. Only the dedicated `tmux.sock` loads `tmux.conf`. No TPM, user tmux reload or simulated keystrokes are used to create panes. Explicit Shell panes use your configured shell and its normal startup files. As with any tmux server, its initial environment persists. Restart the private server after changing provider credentials in environment variables or the tmux profile.
- `NVIM_APPNAME=nvim-source-first` and `-u` keep Neovim separate from the regular config, data and undo history. The runtime uses its own lock, not your daily editor's configuration.
- The lead Pi process uses `--session-dir` under `pi/<project>` for main and `pi/<project>.<task>` for named tasks in the state directory. **Login, settings, models, extensions and project trust are shared** with normal Pi. Changing Pi settings here can affect normal Pi. This is not a sandbox. The checkout and files you edit are real.

## Runtime and development

- **Ghostty** displays the terminal. **tmux** keeps sessions and processes alive. **Neovim** runs the Lua editor and review views. **Pi** runs its own Node.js CLI, extensions and session store. **Git** provides worktrees and saved comparison objects.
- **Bun** runs the TypeScript launcher and short-lived helpers in [core/](core/). They exit after each operation. There’s no background service, database server, build step or runtime npm dependency; [activity history](#activity-history) is a local SQLite file. The optional Python host for notebooks and your project’s own tools are independent.
- **mise** installs the versions in [mise.toml](mise.toml). [The bootstrap](run) resolves Bun directly in mise’s installation directory, even if `~/.bun/bin` comes first or Ghostty has no mise shell hook. It uses `MISE_DATA_DIR`, otherwise the XDG mise directory or `~/.local/share/mise`. It starts in the trusted profile with dotenv and auto-install disabled, then restores the caller’s directory. It does not change your shell’s tool versions. Pi still chooses its native Node runtime.
- The helpers use POSIX file locks, descriptor-relative reads and resource limits. The supported targets are macOS and glibc Linux on arm64 or x86-64. The checkout scanner refuses unknown file layouts rather than following links or recording an unreliable match.

To develop the helpers, review the pins before trusting this checkout. From `source-first/`:

```sh
mise trust ./mise.toml                      # once, after inspection
mise exec -- bun install --frozen-lockfile --ignore-scripts
mise exec -- bun run typecheck
mise exec -- bun test core
```

The [lockfile](bun.lock) covers development dependencies. The core typecheck excludes the native Pi extension, which needs the matching Pi and pi-vim APIs. The end-to-end test drivers still use Python 3.9+; opening and using the IDE does not.

## Verify and roll back

From the dotfiles root, use `bash tests/source-acceptance.sh --check` for preflight and `bash tests/source-acceptance.sh` for the complete offline regression suite. This includes a real attached terminal workflow, project/session pickers, the pane menus, fleet switching and a simulated child-status service. The optional macOS-only `python3 tests/source-child.py` also drives a real lead and two real pi-subagents processes with a loopback model. It needs the specific installed Pi and extension versions noted in that file. Neither test authenticates to a cloud provider.

For individual checks run `bash tests/source-first.sh` for the baseline and `bash tests/source-editor.sh` for the installed runtime (requires TypeScript, Pyright and Lua language servers). Run `bash tests/source-search.sh` for the file and text search frame, preview, resize and navigation. To capture the startup layout without sending a message, use `python3 tests/source-scene.py /tmp/sf-start --startup --size 240x63 --keys 'tmux:editor=C-l' --keys 'tmux:pi=C-l'`.

Run `python3 tests/source-restore.py` to close and reopen a project, also after a crash and with damaged files. Run `python3 tests/source-reload.py` for the reload key, also while Pi works. Run `python3 tests/source-plan.py` for the plan of a task and `python3 tests/source-interview.py` for the questions before it. Run `python3 tests/source-worktrees.py` for an agent that works in worktrees its window does not show. Run `python3 tests/source-logs.py` to freeze a Pi, kill a tab and break an editor, and check what the diagnostic log says about it. Run `python3 tests/source-tabs.py` for live tab switching, background completion, model and draft isolation, routing, checkout changes and resume. `node --experimental-strip-types --test source-first/pi/tab-host.test.ts` checks the pane guards and lifecycle on a private tmux socket. Run `python3 tests/source-pi.py` after caching the npm package. It drives the native Pi TUI against a loopback-only simulated provider with a real read tool, streaming, dialogs, draft recovery and editor-conflict checks (tested with Pi 1.11.0 and 1.12.0). `python3 tests/source-context.py` additionally checks two real task worktrees, swapped panes, renumbering and stale endpoints. Run `bash tests/source-review.sh` for Git, drafts and the checks drawer and `python3 tests/source-evidence.py` for snapshot edge cases. `python3 tests/source-picker.py` checks the project/session modals; `python3 tests/source-open.py` checks the pane menus and recovery. Tests use disposable sockets, isolated Pi config and temporary directories, not a running session. For the GUI check, open `source-first --ghostty .`, confirm focus/zoom, inspect `/session` and `/hotkeys`, detach and reopen the same project. Verify modified Enter in a disposable prompt before relying on it.

Detaching leaves agents running. Before resuming edits in the same checkout, verify that any agents writing there have finished or deliberately stop them. Then detach and launch your regular tools. To retire this profile, first save your work and exit all applications, including utility panes and windows, in **every project**. Keep the state directory: it can contain real working copies, not just caches. Inspect the dedicated server before stopping it. Never use a bare `tmux kill-server`.

```sh
sock="${XDG_STATE_HOME:-$HOME/.local/state}/source-first/tmux.sock"
tmux -S "$sock" list-panes -a -F '#S #W #{pane_id} exited=#{pane_dead} #{pane_current_command}'
# Only after confirming all work is saved and all applications have exited:
tmux -S "$sock" kill-server
# Optional: inspect the link before removing it. Keep history and backups.
ls -l "$HOME/.local/bin/source-first"
# Only if it is the Source First symlink into this checkout:
# unlink "$HOME/.local/bin/source-first"
```
