// Read-only popup over a frozen activity snapshot. No workspace actions.
import subprocess from "node:child_process";
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { Comparison, HistoryRow, HistoryView } from "./activity.ts";
import { cellWidth, fit, RESET, rgb, safe, width } from "./picker.ts";
import { terminalSize } from "./terminal.ts";

const mocha = {
  base: "#181825",
  selection: "#39304e",
  text: "#cdd6f4",
  muted: "#bac2de",
  title: "#cba6f7",
  blue: "#89b4fa",
  green: "#a6e3a1",
  amber: "#fab387",
  red: "#f38ba8",
};
type Line = { text: string; color?: string; selected?: boolean; tail?: string };
const line = (text: string, color?: string): Line => ({ text, color });

function stateColor(state: string): string {
  if (["error", "failed", "timeout", "rejected"].includes(state)) return mocha.red;
  if (["partial", "unknown", "unavailable", "waiting", "paused", "stopped", "interrupted"].includes(state))
    return mocha.amber;
  if (["passed", "complete", "done", "saved", "returned", "released"].includes(state)) return mocha.green;
  return mocha.blue;
}

function projectTask(row: HistoryRow, cells: number): string {
  const project = safe(row.project), task = safe(row.task);
  const full = `${project} / ${task}`;
  if (width(full) <= cells) return full;
  if (cells < 7) return fit(`${project.slice(-2)}:${task}`, cells);
  const separator = cells < 25 ? "/" : " / ";
  const budget = cells - width(separator);
  const taskCells = Math.min(width(task), Math.max(3, Math.floor((budget - 12) / 2)));
  const projectCells = budget - taskCells;
  const suffix = /-[0-9a-f]{12}$/.exec(project)?.[0];
  const short = width(project) <= projectCells || !suffix
    ? fit(project, projectCells)
    : projectCells > 13
      ? fit(project.slice(0, -13), projectCells - 13) + suffix
      : "…" + suffix.slice(1 - projectCells);
  return short + separator + fit(task, taskCells);
}

function listing(row: HistoryRow, cells: number, selected: boolean, stacked: boolean): Line[] {
  const stamp = new Date(row.at).toISOString().slice(5, 16).replace("T", " ");
  const date = cells < 24 ? stamp.slice(6) : stamp;
  const marker = selected ? "▎" : " ";
  const status = `${safe(row.kind)}:${safe(row.state)}`;
  if (stacked) return [
    { text: `${marker}${date}  ${status}`, color: stateColor(row.state), selected },
    { text: ` ${projectTask(row, cells - 1)}`, selected },
  ];
  const prefix = `${marker}${date}  ${status}  `;
  return [{ text: prefix, tail: projectTask(row, cells - width(prefix)), color: stateColor(row.state), selected }];
}

function wrap(text: string, cells: number): string[] {
  const lines: string[] = [];
  let current = "", used = 0;
  for (const char of text) {
    const size = cellWidth(char);
    if (current && used + size > cells) {
      lines.push(current);
      current = "";
      used = 0;
    }
    current += size > cells ? "…" : char;
    used += Math.min(size, cells);
  }
  return [...lines, current];
}

function details(row: HistoryRow, cells: number): Line[] {
  const lines: Line[] = [];
  const add = (text: string, color?: string) => lines.push(...wrap(safe(text), cells).map((s) => line(s, color)));
  add(`${row.kind}: ${row.state}`, stateColor(row.state));
  add(`Observed: ${new Date(row.at).toISOString().replace("T", " ").replace("Z", " UTC")}`);
  add(`Project: ${row.project}`);
  add(`Task: ${row.task}`);
  if (row.kind === "fleet") {
    add(row.state === "unknown" || row.count === undefined
      ? "Active children: unavailable"
      : `Active children reported: ${row.count}${row.state === "partial" ? " (partial)" : ""}`);
    if (row.omitted !== undefined) add(`Children omitted: ${row.omitted}`);
  }
  if (row.kind === "tool" && row.tool) add(`Tool: ${row.tool}`);
  if (row.kind === "check") {
    add("Check result as of completion only.", mocha.muted);
    if (row.runner) add(`Runner: ${row.runner}`);
    if (row.count !== undefined) add(`Tests passed: ${row.count}`);
    if (row.failed !== undefined) add(`Tests failed: ${row.failed}`);
    add(`Evidence at completion: ${row.freshness ?? "unverified"}`);
    add(row.digest ? "v  Compare saved evidence (no rerun)" : "No comparable saved evidence", mocha.muted);
  }
  for (const [label, value] of [["Session", row.session], ["Entry", row.entry], ["Reference", row.ref]])
    if (value !== undefined) add(`${label}: ${value}`, mocha.blue);
  add("Saved outcomes are not approvals.", mocha.muted);
  return lines;
}

// Reads can batch keys, split escape sequences or split a UTF-8 character.
class TimelineKeys {
  private decoder = new StringDecoder("utf8");
  private rest = "";
  private pasted = false;

  *read(bytes: Buffer): Generator<{ key: string; pasted: boolean }> {
    this.rest += this.decoder.write(bytes);
    while (this.rest) {
      let key = String.fromCodePoint(this.rest.codePointAt(0)!);
      if (key === "\x1b") {
        const sequence = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O.)/.exec(this.rest)?.[0];
        if (sequence) key = sequence;
        else if (this.rest.length === 1 || /^\x1b[\[O]/.test(this.rest)) {
          if (bytes.length) return;
          if (this.rest.length > 1) {
            this.rest = "";
            return;
          }
        }
      }
      this.rest = this.rest.slice(key.length);
      if (key === "\x1b[200~") this.pasted = true;
      else if (key === "\x1b[201~") this.pasted = false;
      else yield { key, pasted: this.pasted };
    }
  }
}

function tty(...args: string[]): string {
  const result = subprocess.spawnSync("stty", args, { stdio: ["inherit", "pipe", "pipe"], encoding: "utf8" });
  if (result.error || result.status !== 0) throw new Error("source-first: cannot configure timeline terminal");
  return result.stdout.trim();
}

export async function showTimeline(load: () => HistoryView, compare: (row: HistoryRow) => Comparison): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return; // The CLI owns plain listing.
  const saved = tty("-g");
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  let left = false, alternate = false;
  const leave = () => { left = true; };
  for (const signal of signals) process.on(signal, leave);
  try {
    // Timed reads distinguish a standalone Escape and allow resize redraws.
    tty("-icanon", "-echo", "-isig", "-ixon", "min", "0", "time", "1");
    alternate = true;
    process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?2004h");
    let index: { row: HistoryRow; search: string }[] = [], matches: HistoryRow[] = [];
    let selected: number | undefined, at = 0, top = 0, scroll = 0;
    let detail = false, query = "", editing: { query: string; selected?: number } | undefined;
    let message = "", pending: { row: HistoryRow; result?: Comparison | "unavailable" } | undefined;
    const invalidate = () => { message = ""; pending = undefined; };
    const filter = () => {
      const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      matches = index.filter(({ search }) => terms.every((term) => search.includes(term))).map(({ row }) => row);
      at = Math.max(0, matches.findIndex((row) => row.id === selected));
      selected = matches[at]?.id ?? selected;
    };
    const reload = (): "enabled" | "disabled" | "unavailable" => {
      let snapshot: HistoryView | undefined;
      try { snapshot = load(); } catch { snapshot = undefined; }
      index = snapshot?.rows.map((row) => ({
        row: { ...row },
        search: [row.project, row.task, row.kind, row.state, row.session, row.entry, row.ref, row.tool, row.runner]
          .join(" ").toLowerCase(),
      })) ?? [];
      const previous = selected;
      filter();
      detail = detail && matches[at]?.id === previous;
      scroll = 0;
      return snapshot ? (snapshot.enabled ? "enabled" : "disabled") : "unavailable";
    };
    let availability = reload();
    const keys = new TimelineKeys(), buffer = Buffer.alloc(512);
    let last = "";
    while (!left) {
      const [cols, rows] = terminalSize(0);
      const cells = Math.max(1, cols - 1);
      const stacked = cells < 74 && rows > 4;
      const find = query || editing ? ` / ${safe(query)}${editing ? "▏" : ""}` : "";
      const hints = editing ? ["Enter apply · Esc cancel"] : detail
        ? ["j/k scroll · Enter/Esc back", "v compare · r reload · q quit"]
        : ["j/k ↑↓ · PgUp/Dn · Enter detail", "/ filter · v compare · r reload · q/Esc quit"];
      const footer = hints.flatMap((hint) => {
        const lines = [""];
        for (const item of hint.split(" · ")) {
          const combined = lines.at(-1) ? `${lines.at(-1)} · ${item}` : item;
          if (width(combined) > cells && lines.at(-1)) lines.push(item);
          else lines[lines.length - 1] = combined;
        }
        return lines;
      });
      const status = message || (pending ? "Comparing saved evidence… no rerun" :
        `${availability === "disabled" ? "Recording off · " : ""}Not live · UTC · ` +
        `${matches.length}${query && matches.length !== index.length ? `/${index.length}` : ""} saved`);
      const header = [line(" Activity history · outcomes aren't approvals", mocha.title)];
      if (rows > 3) header.push(line(status, pending || message ? mocha.blue : mocha.muted));
      if (find && rows > 4) header.push(line(find, mocha.blue));
      const foot = rows - header.length >= 2 ? footer.slice(0, Math.max(1, rows - header.length - 2)) : [];
      const height = Math.max(0, rows - header.length - foot.length);
      const page = Math.max(1, Math.floor(height / (stacked ? 2 : 1)));
      const row = matches[at];
      let body: Line[];
      let detailEnd = 0;
      if (detail && row) {
        const all = details(row, cells);
        detailEnd = Math.max(0, all.length - height);
        scroll = Math.min(scroll, detailEnd);
        body = all.slice(scroll, scroll + height);
      } else if (row) {
        top = Math.max(0, Math.min(top, matches.length - page, at));
        if (at >= top + page) top = at - page + 1;
        body = matches.slice(top, top + page).flatMap((entry) => listing(entry, cells, entry.id === selected, stacked));
      } else {
        const empty = availability === "unavailable" ? "Activity history unavailable."
          : index.length ? "No matching observations."
          : availability === "disabled" ? "Recording is off; no saved observations." : "No saved observations yet.";
        body = wrap(empty, cells).map((s) => line(s, mocha.amber));
      }
      const screen = [...header, ...body.slice(0, height)];
      while (screen.length < rows - foot.length) screen.push(line(""));
      screen.push(...foot.map((hint) => line(hint, mocha.muted)));
      const frame = screen.map(({ text, color, selected, tail }) => {
        const clipped = fit(text, cells);
        const remainder = cells - width(clipped);
        const suffix = tail ? fit(tail, remainder) : "";
        return `\x1b[38;2;${rgb(color ?? mocha.text)};48;2;${rgb(selected ? mocha.selection : mocha.base)}m` +
          clipped + (suffix ? `\x1b[38;2;${rgb(mocha.text)}m${suffix}` : "") +
          " ".repeat(remainder - width(suffix)) + RESET;
      }).join("\r\n");
      if (frame !== last) {
        process.stdout.write("\x1b[H\x1b[2J" + frame);
        last = frame;
      }
      if (pending && pending.result === undefined) {
        try { pending.result = compare({ ...pending.row }); } catch { pending.result = "unavailable"; }
      }
      // The callback is synchronous. Consume queued keys before publishing its answer.
      const count = fs.readSync(0, buffer, 0, buffer.length, null);
      for (const { key, pasted } of keys.read(buffer.subarray(0, count))) {
        if (!pasted && (key === "\x03" || key === "\x04")) { leave(); break; }
        if (editing) {
          if (!pasted && key === "\x1b") {
            ({ query, selected } = editing);
            editing = undefined;
          } else if (!pasted && (key === "\r" || key === "\n")) editing = undefined;
          else if (!pasted && (key === "\x7f" || key === "\b")) query = Array.from(query).slice(0, -1).join("");
          else if (query.length < 160 && /^[^\p{C}]$/u.test(key)) query += key;
          else continue;
          filter();
          continue;
        }
        if (pasted) continue;
        if (key === "q" || (key === "\x1b" && !detail)) { leave(); break; }
        if (key === "r") {
          invalidate();
          availability = reload();
        } else if (key === "/") {
          invalidate();
          editing = { query, selected };
          detail = false;
        } else if (key === "\r" || key === "\n" || key === "\x1b") {
          invalidate();
          detail = !detail && Boolean(matches[at]);
          scroll = 0;
        } else if (key === "v" && matches[at]?.kind === "check" && !pending) {
          const check = matches[at];
          message = check.digest ? "" : "No comparable saved evidence";
          if (check.digest) pending = { row: check };
        } else {
          const step = detail ? height : page;
          const delta = ["j", "\x1b[B", "\x1bOB"].includes(key) ? 1 : ["k", "\x1b[A", "\x1bOA"].includes(key) ? -1
            : key === "\x1b[6~" ? step : key === "\x1b[5~" ? -step : 0;
          if (delta) {
            invalidate();
            if (detail) scroll = Math.max(0, Math.min(detailEnd, scroll + delta));
            else {
              at = Math.max(0, Math.min(matches.length - 1, at + delta));
              selected = matches[at]?.id ?? selected;
            }
          }
        }
      }
      if (!count && pending?.result) {
        message = `Saved check comparison: ${pending.result}`;
        pending = undefined;
      }
      if (!left) await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally {
    try { tty(saved); }
    finally {
      for (const signal of signals) process.off(signal, leave);
      if (alternate) process.stdout.write(RESET + "\x1b[?2004l\x1b[?25h\x1b[?1049l");
    }
  }
}
