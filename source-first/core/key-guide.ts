// Read-only keyboard guide for the tmux popup.
import subprocess from "node:child_process";
import { readSync } from "node:fs";
import { terminalSize } from "./terminal.ts";
import { fit, width, wrap, paint, sides, splitSides, titleChip, palette, RESET, rgb } from "./picker.ts";

export const SECTIONS: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  [
    "Workspace",
    [
      ["Ctrl-E", "Pick a project"],
      ["Ctrl-H/J/K/L", "Move between splits and panes"],
      ["Ctrl-S | / v", "Open to the right"],
      ["Ctrl-S - / o", "Open below / in a new window"],
      ["Ctrl-S f / m", "Fleet / zoom"],
      ["Ctrl-S s / t", "Open sessions / task"],
      ["Ctrl-S y", "Read activity timeline"],
      ["Ctrl-S p / n", "Previous / next window"],
      ["Ctrl-S r / R", "Restart an exited pane / reload all here"],
    ],
  ],
  [
    "Changes",
    [
      ["Space gd", "Review changes from Neovim or Pi Normal"],
      ["j/k · ]h/[h", "Next / previous change across files"],
      ["Space gw / W", "Other worktrees / from the changes list"],
      ["S", "Switch comparison scope"],
      ["v · Ctrl-K", "In other worktrees: select / into the code"],
      ["P / A", "Pin pre-message files / checkpoint disk"],
      ["Enter / Esc", "Open here / restore your place"],
    ],
  ],
  [
    "Supervision",
    [
      ["Space pt", "Follow agents of this task in Neovim"],
      ["Space ph", "Read activity timeline"],
      ["Space pn / pD", "Open or hide this task's plan / discard it"],
      ["Space pr / pR", "Stage this step / the whole plan for Pi"],
      ["K", "In the plan: read Pi's report on this step"],
      ["/steps in Pi", "Plan something big together; Space pn reads it"],
      ["Space pq in Pi", "Open the question that Pi waits for"],
      ["T / H", "In Agents: hold / release new lead tools"],
      ["F7 / F8", "Pi: inspect / stop lead, not background"],
      ["Space gu / ww", "Compare draft / save if disk unchanged"],
      ["Space gt", "Checks: r compare, R rerun"],
    ],
  ],
  [
    "Pi conversation",
    [
      ["Space t", "Pi tabs: o open, n next, p previous"],
      ["Space t1–9 / tx", "Jump to a tab / confirm close"],
      ["Space m / r", "Pick model / reasoning effort in Normal"],
      ["Shift-Tab", "Cycle reasoning effort"],
      ["Insert Ctrl-Y", "Send now; Shift-Enter previews"],
      ["Esc, Space c", "Leave the prompt and read the chat"],
      ["hjkl · [[/]]", "Move / jump between messages"],
      ["/ · n/N", "Find shown text / repeat the search"],
      ["Ctrl-Alt-T", "Search recorded tool results too"],
      ["v/V · y", "Select characters or lines, then yank"],
      ["Esc / i", "Return to Normal / Insert in the prompt"],
    ],
  ],
];
const TITLE = "Source First keys";
const OPENS_FROM = "from Space ? in Neovim and Pi Normal, or Ctrl-S ? anywhere";
const READ_ONLY = "Read only. Your place and your draft stay as they are.";
const { text, muted, panel, mauve } = palette;
export type Line = readonly [label: string, color?: string, bold?: boolean][];
const plain = (line: Line) => line.map(([label]) => label).join("");
export function* lines(cols: number): Generator<Line> {
  const keyIndent = cols >= 12 ? "  " : "";
  const detailIndent = cols >= 12 ? "    " : "";
  for (const [section, entries] of SECTIONS) {
    yield [];
    yield [[fit(section, cols), text, true]];
    for (const [key, label] of entries) {
      if (width(label) + 22 <= cols) {
        yield [[keyIndent + key.padEnd(20), text], [label, muted]];
      } else {
        for (const row of wrap(key, cols - keyIndent.length)) yield [[keyIndent + row, text]];
        for (const row of wrap(label, cols - detailIndent.length)) yield [[detailIndent + row, muted]];
      }
    }
  }
}

export function frame(cols: number, rows: number, offset: number): { screen: string; at: number; page: number } {
  const framed = cols >= 24 && rows >= 6;
  // Leave one terminal column untouched so drawing never relies on autowrap.
  const cells = Math.max(1, cols - (framed ? 3 : 1));
  const inset = cells >= 34 ? " " : "";
  const inner = cells - inset.length * 2;
  const hasFooter = rows >= 3;
  const page = Math.max(1, rows - (framed ? 2 : 0) - (hasFooter ? 2 : 1));
  const title = ` ${TITLE} `;
  const close = inner >= 29 ? "Esc close" : "Esc";
  const showOrigin = width(title + OPENS_FROM + close) + 3 <= inner;
  const body = [...(showOrigin ? [] : wrap(OPENS_FROM, inner).map((label): Line => [[label, muted]])), ...lines(inner)];
  const at = Math.max(0, Math.min(body.length - page, offset));
  const [label, space, escape] = splitSides(title, close, inner - (showOrigin ? width(OPENS_FROM) + 1 : 0));
  const fill = `\x1b[48;2;${rgb(panel)}m`;
  // paint() resets SGR after each span; reapply panel fill to keep the frame solid.
  const ink = (label: string, color = text, bold = false) => paint(label, color, bold, panel) + fill;
  const edge = framed ? ink("│", mauve) : "";
  const row = (content: string) => fill + edge + inset + content + inset + edge + RESET;
  const border = (left: string, right: string) => ink(left + "─".repeat(cells) + right, mauve) + RESET;
  const header = titleChip(label) + fill + (showOrigin ? " " + ink(OPENS_FROM, muted) : "") + space + ink(escape, muted);
  const screen = framed ? [border("┌", "┐")] : [];
  screen.push(row(header));
  if (rows >= 2) for (let index = 0; index < page; index++) {
    const line = body[at + index] ?? [];
    screen.push(row(line.map(([label, color, bold]) => ink(label, color, bold)).join("") +
      " ".repeat(inner - width(plain(line)))));
  }
  if (hasFooter) {
    const readOnly = inner >= 68 ? READ_ONLY : inner >= 42 ? "Read only · draft and place stay" : "Read only";
    screen.push(row(ink(sides(readOnly, body.length > page ? "j k scroll" : "", inner), muted)));
  }
  if (framed) screen.push(border("└", "┘"));
  return { screen: screen.join("\r\n"), page, at };
}
export function show(): void {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log(TITLE);
    console.log(OPENS_FROM);
    console.log(Array.from(lines(96), plain).join("\n"));
    return;
  }
  const saved = subprocess.spawnSync("stty", ["-g"], { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
  if (saved.error || saved.status !== 0) throw new Error("source-first: cannot read terminal settings");
  let at = 0,
    last = "";
  try {
    // Timed reads allow resize redraws without busy-waiting. Read signals as keys
    // so cancellation always passes through the terminal restoration below.
    const mode = subprocess.spawnSync("stty", ["-icanon", "-echo", "-isig", "min", "0", "time", "2"], {
      stdio: "inherit",
    });
    if (mode.error || mode.status !== 0) throw new Error("source-first: cannot configure terminal");
    process.stdout.write("\x1b[?1049h\x1b[?25l");
    const buffer = Buffer.alloc(64);
    while (true) {
      const [cols, rows] = terminalSize(0);
      const { screen, page, at: start } = frame(cols, rows, at);
      at = start;
      const position = `${cols},${rows},${at}`;
      if (last !== position) {
        process.stdout.write("\x1b[H\x1b[2J" + screen);
        last = position;
      }
      const count = readSync(0, buffer, 0, buffer.length, null);
      if (!count) continue; // VTIME expiration, not EOF on this terminal.
      const key = buffer.toString("utf8", 0, count);
      if (["\x1b", "q", "\r", "\n", "\x04", "\x03"].includes(key)) break;
      at +=
        (
          {
            j: 1,
            k: -1,
            "\x1b[A": -1,
            "\x1b[B": 1,
            f: page,
            " ": page,
            b: -page,
            "\x1b[5~": -page,
            "\x1b[6~": page,
          } as Record<string, number>
        )[key] ?? 0;
    }
  } finally {
    try {
      const restored = subprocess.spawnSync("stty", [saved.stdout.trim()], { stdio: "inherit" });
      if (restored.error || restored.status !== 0)
        throw new Error("source-first: cannot restore terminal settings");
    } finally {
      process.stdout.write("\x1b[?25h\x1b[?1049l");
    }
  }
}
export function main(_args: string[]): void {
  show();
}
