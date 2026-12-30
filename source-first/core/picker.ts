// Terminal-native project/session picker. Row text never supplies commands.
import subprocess from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { basename, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { terminalSize } from "./terminal.ts";
import { COMBINING, WIDE, contains } from "./unicode-width.ts";
import type { Agent } from "./fleet.ts";

export const RESET = "\x1b[0m";
export const COLORS =
  "fg:#cdd6f4,bg:#181825,fg+:#cdd6f4,bg+:#39304e,hl:#89b4fa,hl+:#89b4fa,prompt:#cba6f7,pointer:#cba6f7,gutter:#181825,header:#cba6f7,header-bg:#27273b,header-border:#27273b,footer:#bac2de,border:#cba6f7,input-border:#45475a,footer-border:#45475a,query:#cdd6f4,ghost:#bac2de";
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
export function columns(): number {
  let fd: number | undefined;
  try {
    fd = openSync("/dev/tty", "r");
    return terminalSize(fd)[0];
  } catch {
    return 96;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
export function room(): number {
  return Math.max(12, columns() - 9);
}
export function sides(left: string, right: string, cells: number): string {
  right = fit(right, Math.max(0, Math.floor(cells / 2)));
  left = fit(left, Math.max(0, cells - width(right) - 2));
  return left + " ".repeat(Math.max(0, cells - width(left) - width(right))) + right;
}
export function pathLabel(path: string): string {
  const rel = relative(homedir(), path);
  return safe(!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") ? "~/" + (rel || ".") : path);
}
export type ActivityAgent = Pick<Agent, "state" | "children">;
export function activity(agents: readonly ActivityAgent[]): [string, string] {
  const counts = new Map<string, number>();
  for (const agent of agents) counts.set(agent.state, (counts.get(agent.state) ?? 0) + 1);
  if (!counts.size) return ["status unavailable", "#bac2de"];
  const known = agents.filter((agent) => agent.children !== "-");
  const active = known.reduce((n, agent) => n + Number(agent.children), 0),
    partial = known.length !== agents.length;
  const labels: string[] = [];
  for (const state of ["error", "waiting"]) {
    const count = counts.get(state) ?? 0;
    counts.delete(state);
    if (count) {
      const label = state === "waiting" ? "waiting for you" : state;
      labels.push(agents.length === 1 ? label : `${count} ${label}`);
    }
  }
  const color = labels.length ? "#fab387" : "#94e2d5";
  if (active) labels.push(`${active}${partial ? "+" : ""} active`);
  else if (
    partial &&
    (labels.length || ["working", "stopped", "done", "idle"].some((state) => counts.has(state)))
  )
    labels.push("? active");
  for (const state of ["working", "exited", "stopped", "done", "idle"]) {
    const count = counts.get(state) ?? 0;
    counts.delete(state);
    if (count) {
      const label =
        (active || partial) && ["stopped", "done", "idle"].includes(state)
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
export function row(title: string, status: string, color: string, detail: string, cells: number): string {
  let line = sides(title, status, cells);
  status = fit(status, Math.max(0, Math.floor(cells / 2)));
  if (status) line = line.slice(0, -status.length) + `\x1b[38;2;${rgb(color)}m${status}${RESET}`;
  return line + "\n\x1b[38;2;186;194;222m" + fit(detail, cells) + RESET;
}
export function entries(
  roots: Map<string, string>,
  agents: readonly Pick<Agent, "root" | "task" | "state" | "children">[],
  cells: number,
): string[] {
  return Array.from(roots, ([path, state]) => {
    const tasks = agents.filter((agent) => agent.root === path);
    const [status, color] = state === "open" ? activity(tasks) : ["not open", "#bac2de"];
    const detail = tasks.length
      ? `${tasks.length} task${tasks.length !== 1 ? "s" : ""} · ${tasks.map((agent) => safe(agent.task)).join(" / ")} · ${pathLabel(path)}`
      : (state === "open" ? "Task details unavailable" : "Git checkout") + " · " + pathLabel(path);
    return row(safe(basename(path) || path), status, color, detail, cells);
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
): [number | null, boolean] {
  const lines = rows.map((row, index) => `${index}\t${row}`).join("\0") + "\0";
  function run(args: string[]): string[] {
    const result = fzf([...MATCHING, ...args], lines, env);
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
  const output = run([
    "--print-query",
    "--with-nth=2..",
    "--bind=double-click:ignore," + binds.join(","),
    ...options,
  ]);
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
): [string[], NodeJS.ProcessEnv] {
  const cells = room(),
    close = fit(escape, Math.floor(cells / 2));
  let header = sides("Ghostty  /  " + title, close, cells);
  if (close) header = header.slice(0, -close.length);
  header = `\x1b[1;38;2;203;166;247m${header}\x1b[22;38;2;186;194;222m${close}`;
  const clean = { ...env };
  delete clean.FZF_DEFAULT_OPTS;
  delete clean.FZF_DEFAULT_OPTS_FILE;
  return [
    [
      "--reverse",
      "--style=minimal",
      "--border=thinblock",
      "--highlight-line",
      "--gap=1",
      "--gap-line=",
      "--no-scrollbar",
      "--no-hscroll",
      "--no-multi",
      "--info=hidden",
      "--header-first",
      "--header=" + header,
      "--header-border=thinblock",
      "--prompt=› ",
      "--ghost=" + ghost,
      "--input-border=bottom",
      "--footer=" + sides(hint, action, cells),
      "--footer-border=top",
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
  action = "↑ ↓ move · ↵ choose",
  close = false,
  at = 0,
): [number | null, boolean] {
  const [options, clean] = modal(title, hint, action, ghost, env);
  return search(options, rows, clean, close, at);
}
export function ask(title: string, note: string, hint: string, ghost: string, env: NodeJS.ProcessEnv): string {
  const [options, clean] = modal(title, hint, "↵ open", ghost, env);
  const answer = fzf(
    [
      "--disabled",
      "--read0",
      ...options,
      "--gap=0",
      "--pointer= ",
      "--color=bg+:#181825",
      "--bind=enter:print-query",
    ],
    note,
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
  const cells = room(),
    [options, clean] = modal(title, "y close it", "Esc keep it", "", env, "Esc back");
  const note = [
    " ",
    `\x1b[1m${fit(name, cells)}${RESET}\n\x1b[38;2;186;194;222m${fit(place, cells)}${RESET}`,
    " ",
    ...lines.map(([color, line]) => `\x1b[38;2;${rgb(color)}m${fit(line, cells)}${RESET}`),
  ];
  return (
    fzf(
      [
        "--no-input",
        "--read0",
        "--ansi",
        ...options,
        "--gap=0",
        "--pointer= ",
        "--color=bg+:#181825",
        "--bind=y:accept,enter:ignore,double-click:ignore",
      ],
      note.join("\0"),
      clean,
    ).status === 0
  );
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
  let hint = sessions ? "Ctrl-S s · restores source, draft and recipient" : "Ctrl-E · open or resume a project";
  if (cells < (sessions ? 84 : 76)) hint = sessions ? "Ctrl-S s · resume project" : "Ctrl-E · open project";
  const [chosen, close] = pick(
    sessions ? "tmux sessions" : "projects",
    hint,
    "Switch project…",
    entries(roots, agents, cells),
    env,
    sessions ? (cells >= 76 ? "↑ ↓ move · " : "") + "↵ choose · Ctrl-X close" : undefined,
    sessions,
    at,
  );
  if (chosen === null) throw new Error("source-first: unknown project selection");
  return [Array.from(roots.keys())[chosen], close];
}
