// Terminal-native project/session picker. Row text never supplies commands.
import subprocess from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { basename, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { terminalSize } from "./terminal.ts";
import { COMBINING, WIDE, contains } from "./unicode-width.ts";
import type { Agent } from "./fleet.ts";

export const RESET = "\x1b[0m";
export const palette = {
  crust: "#11111b",
  panel: "#2a2a3f",
  selection: "#43385f",
  text: "#cdd6f4",
  muted: "#a6adc8",
  subtle: "#8e93ad",
  mauve: "#cba6f7",
  blue: "#89b4fa",
  teal: "#94e2d5",
  yellow: "#f9e2af",
  peach: "#fab387",
  red: "#f38ba8",
};
const { panel, selection, text, muted, mauve, blue, teal, yellow, peach, red } = palette;
export const COLORS = `fg:${text},bg:${panel},fg+:${text},bg+:${selection},hl:${blue},hl+:${blue},prompt:${mauve},pointer:${mauve},gutter:${panel},header:${muted},footer:${muted},border:${mauve},query:${text},ghost:${muted}`;
function escaped(char: string): string {
  const simple: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t", "\\": "\\\\" };
  if (simple[char]) return simple[char];
  const code = char.codePointAt(0)!;
  return code < 256
    ? "\\x" + code.toString(16).padStart(2, "0")
    : code < 65536
      ? "\\u" + code.toString(16).padStart(4, "0")
      : "\\U" + code.toString(16).padStart(8, "0");
}
export function safe(text: unknown): string {
  return Array.from(String(text), (char) => (/\p{C}/u.test(char) ? escaped(char) : char)).join("");
}
// Python's path repr is part of the plain fleet listing, including quote choice.
export function repr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  return (
    quote +
    Array.from(text, (char) =>
      char === quote
        ? "\\" + char
        : char === "\\" || (/[\p{C}\p{Z}]/u.test(char) && char !== " ")
          ? escaped(char)
          : char,
    ).join("") +
    quote
  );
}
export function cellWidth(char: string): number {
  const code = char.codePointAt(0)!;
  return contains(COMBINING, code) ? 0 : contains(WIDE, code) ? 2 : 1;
}
export function width(text: string): number {
  return Array.from(text).reduce((n, char) => n + cellWidth(char), 0);
}
export function fit(text: string, cells: number): string {
  if (cells <= 0) return "";
  if (width(text) <= cells) return text;
  let result = "",
    used = 0;
  for (const char of text) {
    const size = cellWidth(char);
    if (used + size > cells - 1) break;
    result += char;
    used += size;
  }
  return result + "…";
}
export function wrap(text: string, cells: number, literal = false): string[] {
  if (cells <= 0) return [""];
  const rows: string[] = [];
  let row = "",
    used = 0;
  for (const word of literal ? [text] : text.trim().split(/\s+/)) {
    if (row && used + 1 + width(word) > cells) {
      rows.push(row);
      row = "";
      used = 0;
    }
    if (row) {
      row += " ";
      used++;
    }
    for (const char of word) {
      const size = cellWidth(char);
      if (size > cells) {
        if (row) rows.push(row);
        rows.push(fit(char, cells));
        row = "";
        used = 0;
      } else {
        if (used + size > cells) {
          rows.push(row);
          row = "";
          used = 0;
        }
        row += char;
        used += size;
      }
    }
  }
  if (row || !rows.length) rows.push(row);
  return rows;
}
function size(required = false): [number, number] {
  let fd: number | undefined;
  try {
    fd = openSync("/dev/tty", "r");
    return terminalSize(fd);
  } catch {
    return required ? [0, 0] : [96, 24];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
export function columns(): number {
  return size()[0];
}
export function room(cols = columns()): number {
  return Math.max(1, cols - 9);
}
export function splitSides(
  left: string,
  right: string,
  cells: number,
  rightCells = Math.floor(cells / 2),
): [string, string, string] {
  right = fit(right, Math.max(0, Math.min(cells - 2, rightCells)));
  left = fit(left, cells - (right ? width(right) + 2 : 0));
  return [left, " ".repeat(Math.max(0, cells - width(left) - width(right))), right];
}
export function sides(left: string, right: string, cells: number, rightCells?: number): string {
  return splitSides(left, right, cells, rightCells).join("");
}
export function pathLabel(path: string): string {
  const rel = relative(homedir(), path);
  return safe(!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") ? "~/" + (rel || ".") : path);
}
export type ActivityAgent = Pick<Agent, "state" | "children"> & Partial<Pick<Agent, "background">>;
export function leadColor(state: string): string {
  switch (state) {
    case "error":
      return red;
    case "waiting":
    case "exited":
    case "ambiguous":
    case "missing":
      return peach;
    case "working":
      return yellow;
    case "done":
      return teal;
    default:
      return muted;
  }
}
export function activity(agents: readonly ActivityAgent[]): [string, string] {
  const counts = new Map<string, number>();
  for (const agent of agents) counts.set(agent.state, (counts.get(agent.state) ?? 0) + 1);
  if (!counts.size) return ["status unavailable", muted];
  const known = agents.filter((agent) => agent.children !== "-");
  const active = known.reduce((n, agent) => n + Number(agent.children), 0),
    partial = known.length !== agents.length;
  const background = new Set(agents.map((agent) => agent.background).filter(Boolean));
  const color = counts.has("error") || background.has("error")
    ? red
    : counts.has("waiting") || counts.has("exited") || background.has("waiting")
      ? peach
      : active
        ? teal
        : background.has("working")
          ? yellow
          : counts.has("done") ? teal : counts.has("working") ? yellow : muted;
  const labels: string[] = [];
  for (const state of ["error", "waiting"]) {
    const count = counts.get(state) ?? 0;
    counts.delete(state);
    if (count) {
      const label = state === "waiting" ? "waiting for you" : state;
      labels.push(agents.length === 1 ? label : `${count} ${label}`);
    }
  }
  // One label covers every parked tab in a task, so it cannot supply a tab count.
  for (const state of ["error", "waiting"]) if (background.has(state)) labels.push(`parked tab ${state}`);
  if (active) labels.push(`${active}${partial ? "+" : ""} active`);
  else if (
    partial &&
    (labels.length || ["working", "stopped", "done", "idle"].some((state) => counts.has(state)))
  )
    labels.push("? active");
  if (background.has("working")) labels.push("parked tab working");
  for (const state of ["working", "exited", "stopped", "done", "idle"]) {
    const count = counts.get(state) ?? 0;
    counts.delete(state);
    if (count) {
      const label =
        ((active || partial) && ["stopped", "done", "idle"].includes(state)) ||
        (background.size && ["working", "stopped", "done", "idle"].includes(state))
          ? `lead${count !== 1 ? "s" : ""} ${state}`
          : state;
      labels.push(agents.length === 1 ? label : `${count} ${label}`);
    }
  }
  if (counts.size) labels.push("status unavailable");
  return [labels.join(" · "), color];
}
export function rgb(color: string): string {
  return [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16)).join(";");
}
export function paint(label: string, fg: string, bold = false, bg?: string): string {
  return `\x1b[${bold ? "1;" : ""}38;2;${rgb(fg)}${bg ? `;48;2;${rgb(bg)}` : ""}m${label}${RESET}`;
}
export function titleChip(title: string): string {
  return paint(title, palette.crust, true, mauve);
}
export function row(title: string, status: string, color: string, detail: string, cells: number): string {
  const statusCells = cells - Math.min(width(title), Math.max(8, Math.floor(cells / 2))) - 2;
  const path = paint(fit(detail, cells), muted);
  if (cells < 42 && width(status) > statusCells)
    return [fit(title, cells), paint(fit(status, cells), color), path].join("\n");
  const [left, space, right] = splitSides(title, status, cells, statusCells);
  return left + space + (right ? paint(right, color) : "") + "\n" + path;
}
export function entries(
  roots: Map<string, string>,
  agents: readonly (Pick<Agent, "root" | "task"> & ActivityAgent)[],
  cells: number,
): string[] {
  return Array.from(roots, ([path, state]) => {
    const tasks = agents.filter((agent) => agent.root === path);
    const [status, color] = state === "open" ? activity(tasks) : ["not open", muted];
    const summary = tasks.length
      ? `${tasks.length} task${tasks.length !== 1 ? "s" : ""} · ${tasks.map((agent) => safe(agent.task)).join(" / ")}`
      : state === "open" ? "Task details unavailable" : "Git checkout";
    const checkout = pathLabel(path);
    const detail = [summary, checkout];
    // In a cramped picker, keep the checkout visible before the task names crowd it out.
    if (width(summary + " · " + checkout) > cells) detail.reverse();
    return row(safe(basename(path) || path), status, color, detail.join(" · "), cells);
  });
}
export const MATCHING = ["--read0", "--print0", "--ansi", "--delimiter=\t", "--tiebreak=begin,index"];
function fzf(args: string[], input: string, env: NodeJS.ProcessEnv): ReturnType<typeof subprocess.spawnSync> {
  const answer = subprocess.spawnSync("fzf", args, {
    input,
    env,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (answer.error) throw new Error(`source-first: cannot run fzf: ${answer.error.message}`);
  return answer;
}
export function search(
  options: string[],
  rows: string[],
  env: NodeJS.ProcessEnv,
  close = false,
  at = 0,
  heading?: string,
): [number | null, boolean] {
  const lines = rows.map((row, index) => `${index}\t${row}`).join("\0") + "\0";
  function run(args: string[], input = lines): string[] {
    const result = fzf([...MATCHING, ...args], input, env);
    if (result.status === 1 || result.status === 130) process.exit(0);
    if (result.status !== 0) throw new Error(`source-first: fzf failed (${result.status ?? result.signal})`);
    const text = String(result.stdout);
    return (text.endsWith("\0") ? text.slice(0, -1) : text).split("\0");
  }
  const moves: [string, string][] = [
    ["up", "up ctrl-k ctrl-p scroll-up"],
    ["down", "down ctrl-j ctrl-n scroll-down"],
    ["page-up", "page-up"],
    ["page-down", "page-down"],
    ["ignore", "left-click"],
  ];
  const binds = [
    "change:first+print(typed)",
    ...moves.flatMap(([action, keys]) => keys.split(" ").map((key) => `${key}:${action}+print(moved)`)),
  ];
  if (close)
    binds.push("enter:print(open)+accept", "ctrl-x:print(close)+accept-non-empty", `load:pos(${at + 1})`);
  const output = run(
    [
      "--print-query",
      "--with-nth=2..",
      "--bind=double-click:ignore," + binds.join(","),
      ...options,
      ...(heading ? ["--header-lines=1", "--gap=1"] : []),
    ],
    heading ? `\t${heading}\0${lines}` : lines,
  );
  if (output.length < 2) return [null, false];
  const query = output[0],
    events = output.slice(1, -1);
  let selected = output.at(-1)!;
  const steps = events.filter((event) => event === "typed" || event === "moved");
  if (query && steps.at(-1) !== "moved") selected = run(["--nth=2..", "--filter=" + query])[0];
  const id = selected.split("\t")[0];
  return [
    /^(0|[1-9][0-9]*)$(?![\s\S])/.test(id) && Number(id) < rows.length ? Number(id) : null,
    events.at(-1) === "close",
  ];
}
export function modal(
  title: string,
  hint: string,
  action: string,
  ghost: string,
  env: NodeJS.ProcessEnv,
  escape = "Esc close",
  [cols, rows] = size(),
): [string[], NodeJS.ProcessEnv] {
  const cells = room(cols);
  const [label, space, close] = splitSides(` ${title} `, cells < 28 ? "Esc" : escape, cells);
  const header = titleChip(label) + space + paint(close, muted);
  const stackFooter = cells < 43 && rows >= 10 && width(hint) + 2 + width(action) > cells;
  const footer = stackFooter
    ? fit(hint, cells) + "\n" + fit(action, cells)
    : sides(hint, action, cells, Math.max(Math.floor(cells / 2), Math.min(width(action), cells - 12)));
  const spacer = rows >= 12 && !stackFooter ? "\n " : "";
  const clean = { ...env };
  delete clean.FZF_DEFAULT_OPTS;
  delete clean.FZF_DEFAULT_OPTS_FILE;
  return [
    [
      "--reverse",
      "--style=minimal",
      "--border=sharp",
      "--padding=0,1",
      "--highlight-line",
      "--gap=0",
      "--gap-line=",
      "--no-scrollbar",
      "--no-hscroll",
      "--ellipsis=…",
      "--no-multi",
      "--info=hidden",
      "--header-first",
      "--header=" + header + spacer,
      "--prompt=› ",
      "--ghost=" + ghost,
      "--footer=" + (spacer ? " \n" : "") + footer,
      "--footer-border=none",
      "--pointer=▎",
      "--color=" + COLORS,
    ],
    clean,
  ];
}
export function pick(
  title: string,
  hint: string,
  ghost: string,
  rows: string[],
  env: NodeJS.ProcessEnv,
  action?: string,
  close = false,
  at = 0,
  heading?: string,
): [number | null, boolean] {
  const [options, clean] = modal(title, hint, action ?? (room() >= 48 ? "↑ ↓ move   Enter choose" : "Enter choose"), ghost, env);
  return search(options, rows, clean, close, at, heading);
}
export function ask(title: string, note: string, hint: string, ghost: string, env: NodeJS.ProcessEnv): string {
  const cells = room(),
    [options, clean] = modal(title, hint, "Enter open", ghost, env);
  const [place, ...notes] = note.split("\0");
  const body = [
    paint(fit(place, cells), text, true),
    ...notes.flatMap((line) => wrap(line, cells).map((part) => paint(part, muted))),
  ];
  const answer = fzf(
    [
      "--disabled",
      "--read0",
      "--ansi",
      ...options,
      "--pointer= ",
      `--color=bg+:${panel}`,
      "--bind=enter:print-query,double-click:ignore",
    ],
    body.join("\0"),
    clean,
  );
  return answer.status === 0 || answer.status === 1 ? String(answer.stdout).replace(/\n+$(?![\s\S])/, "") : "";
}
export function confirm(
  title: string,
  name: string,
  place: string,
  lines: [string, string][],
  env: NodeJS.ProcessEnv,
): boolean {
  const dimensions = size(true);
  const [cols, rows] = dimensions;
  if (!cols || !rows) return false;
  const cells = room(cols);
  // Don't let a scrollable list hide the identity or a loss behind a live y.
  // Reserve two border rows, and up to two rows each for header and footer.
  const note = [
    ...wrap(name, cells, true).map(part => paint(part, text, true)),
    ...wrap(place, cells, true).map(part => paint(part, muted)),
    " ",
    ...lines.flatMap(([color, line]) => wrap(line, cells).map(part => paint(part || " ", color))),
  ];
  const fits = cells >= 24 && note.length + 6 <= rows;
  const [options, clean] = modal(
    title, fits ? "y close it" : "Enlarge to close", "Esc keep it", "", env, "Esc back", dimensions,
  );
  const answer = fzf(
    [
      "--no-input",
      "--read0",
      "--ansi",
      ...options,
      "--pointer= ",
      `--color=bg+:${panel}`,
      "--bind=resize:abort,enter:ignore,double-click:ignore,y:" + (fits ? "print(close)+accept" : "ignore"),
    ],
    note.join("\0"),
    clean,
  );
  if (!fits || answer.status !== 0 || !String(answer.stdout).startsWith("close\n")) return false;
  // Also catch a resize between measurement and fzf taking over the tty.
  const [nowCols, nowRows] = size(true);
  return cols === nowCols && rows === nowRows;
}
export function choose(
  roots: Map<string, string>,
  agents: Agent[],
  env: NodeJS.ProcessEnv,
  sessions = false,
  at = 0,
): [string, boolean] {
  if (!Bun.which("fzf", { PATH: env.PATH }))
    throw new Error("source-first: project/session search needs fzf; Ctrl-S w opens the tmux tree");
  const cells = room();
  const hint = sessions ? "Ctrl-S s · resume project" : "Ctrl-E · open project";
  const action = sessions ? (cells >= 55 ? "Enter choose   Ctrl-X close" : "Enter · Ctrl-X close") : undefined;
  const [chosen, close] = pick(
    sessions ? "tmux sessions" : "projects",
    hint,
    "Switch project…",
    entries(roots, agents, cells),
    env,
    action,
    sessions,
    at,
  );
  if (chosen === null) throw new Error("source-first: unknown project selection");
  return [Array.from(roots.keys())[chosen], close];
}
