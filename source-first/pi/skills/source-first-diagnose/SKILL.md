---
name: source-first-diagnose
description: Investigate problems with Source First itself - Pi, Neovim or tmux panes that froze, stopped responding, timed out, crashed or vanished. Use when the user reports such a problem or asks to look at the Source First logs. Not for bugs in the user's own project.
---

# Diagnose Source First

Investigate only. Do not restart, close, kill or change anything unless the user asks.

1. Run `source-first --diagnose --since 15m`. Choose the period from what the user said. Add `--json` for structured data.
2. Read COVERAGE first. If a program has no log, its silence proves nothing.
3. For each code that matters, run `source-first --explain CODE`. It names likely causes, the source file and the next check.
4. Follow one action across programs with `source-first --logs --op ID`. Get more detail with `--logs --since`, `--component` or `--level`.
5. Only then read the source file that `--explain` names. Paths are relative to the Source First repository.

Report to the user:

- **What is known**, with the time, code and op of each entry you rely on.
- **What is likely**, marked as your conclusion.
- **What the log cannot tell.** Keep every UNKNOWN from the report. Never turn it into a cause.
- One next step.

The log has codes, numbers and times only. It has no prompts, file names or error messages. Ask the user for those if you need them.
