// Read-only popup over a frozen activity snapshot. No workspace actions.
import subprocess from "node:child_process";
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { MAX_DAYS, MAX_ROWS, type Comparison, type HistoryRow, type HistoryView } from "./activity.ts";
import { cellWidth, fit, RESET, rgb, safe, width } from "./picker.ts";
import { terminalSize } from "./terminal.ts";

const mocha = {
  crust: "#11111b",
  base: "#1e1e2e",
  panel: "#2a2a3f",
  selection: "#43385f",
  found: "#5d4f8a",
  text: "#cdd6f4",
  muted: "#a6adc8",
  title: "#cba6f7",
  yellow: "#f9e2af",
  green: "#a6e3a1",
  peach: "#fab387",
  red: "#f38ba8",
};
type Span = { text: string; color?: string; background?: string; bold?: boolean };
type Line = { parts: Span[]; background?: string };
type Availability = "enabled" | "disabled" | "unavailable";
type Answer = { result: Comparison; at: number } | { result: "no evidence" };
const span = (text: string, color?: string): Span => ({ text, color });
const line = (text: string, color?: string): Line => ({ parts: [span(text, color)] });
const spanWidth = (parts: Span[]) => parts.reduce((total, part) => total + width(part.text), 0);
const clock = (at: number) => new Date(at).toISOString().slice(11, 19);
const observed = (at: number) => new Date(at).toISOString().replace("T", " ").replace("Z", " UTC");
const searchTerms = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

function stateColor(state: string): string {
  if (["error", "failed", "rejected"].includes(state)) return mocha.red;
  if (["partial", "unknown", "unavailable", "waiting", "paused", "timeout", "interrupted"].includes(state))
    return mocha.peach;
  return mocha.text; // A historical outcome is not a current status, even if it passed.
}

function projectTask(row: HistoryRow, cells: number): string {
  const project = safe(row.project).replace(/-[0-9a-f]{12}$/, "");
  const task = safe(row.task);
  const suffix = " · " + safe(row.project.slice(-5));
  const room = cells - width(suffix) - 3;
  if (room < 2) return fit(project + "/" + task, cells);
  const taskRoom = Math.min(width(task), Math.max(Math.floor(room / 2), room - width(project)));
  return fit(project, room - taskRoom) + " / " + fit(task, taskRoom) + suffix;
}

function summary(row: HistoryRow): string {
  switch (row.kind) {
    case "fleet": return row.state === "unknown" ? "Children unknown"
      : row.state === "partial" ? "Children partial" : `${row.count} active reported`;
    case "tools": return "Lead tools " + row.state;
    case "lead": return "Lead " + row.state;
    case "review": return "Checkpoint " + row.state;
    case "child": return "Child " + row.state;
    case "tool": return `${row.tool} ${row.state}`;
    case "check": return `${row.runner} check ${row.state}`;
  }
}

function recorded(row: HistoryRow): string {
  switch (row.kind) {
    case "check": return [
      row.count === undefined ? "" : `${row.count} passed`,
      row.failed === undefined ? "" : `${row.failed} failed`,
    ].filter(Boolean).join(", ") + ((row.count !== undefined || row.failed !== undefined) ? " · " : "") +
      `${row.freshness ?? "unverified"} at completion`;
    case "child":
    case "tool": return row.ref ? `ref ${row.ref.slice(0, 6)}…` : "";
    case "fleet": return row.state === "unknown" ? "not zero" : row.state === "partial"
      ? `${row.count} reported${row.omitted === undefined ? "" : `, ${row.omitted} omitted`}` : "a report, not an all-clear";
    case "review": return "may since be replaced";
    default: return "";
  }
}

function marked(text: string, terms: string[], color: string, bold = false): Span[] {
  const lower = text.toLowerCase(), positions = new Set<number>();
  for (const term of terms) {
    for (let start = lower.indexOf(term); start !== -1; start = lower.indexOf(term, start + 1)) {
      for (let i = start; i < start + term.length; i++) positions.add(i);
    }
  }
  const parts: Span[] = [];
  for (let start = 0; start < text.length;) {
    const found = positions.has(start);
    let end = start + 1;
    while (end < text.length && positions.has(end) === found) end++;
    parts.push({ text: text.slice(start, end), color: found ? mocha.text : color, bold: bold || found,
      background: found ? mocha.found : undefined });
    start = end;
  }
  return parts;
}

function columns(cells: number): [number, number, number] {
  return [17, 23, Math.min(31, Math.floor((cells - 41) * 0.55))];
}

function listing(row: HistoryRow, cells: number, selected: boolean, stacked: boolean, terms: string[]): Line[] {
  const marker = span(selected ? "▎" : " ", mocha.title);
  const background = selected ? mocha.selection : undefined;
  const date = observed(row.at).slice(5, 19);
  const status = safe(summary(row));
  const color = stateColor(row.state);
  const freshness = row.kind === "check" && row.freshness ? `${row.freshness} at completion` : "";
  if (stacked) {
    const project = projectTask(row, cells - 1);
    const showFreshness = freshness && width(project) + width(freshness) + 3 <= cells;
    return [
      { parts: [marker, span(date + (cells < 30 ? " " : "  "), mocha.muted), ...marked(status, terms, color, selected)], background },
      { parts: [marker, ...marked(project, terms, mocha.text, selected), ...(showFreshness
        ? [span(" ".repeat(cells - 1 - width(project) - width(freshness)) + freshness, mocha.muted)] : [])], background },
    ];
  }
  const [timeCells, statusCells, projectCells] = columns(cells);
  const what = fit(status, statusCells - 2);
  const project = projectTask(row, projectCells - 2);
  const room = cells - 1 - timeCells - statusCells - projectCells;
  let metadata = safe(recorded(row));
  if (row.kind === "check" && width(metadata) > room) metadata = width(freshness) <= room ? freshness : "";
  return [{ parts: [marker, span(date.padEnd(timeCells), mocha.muted), ...marked(what, terms, color, selected),
    span(" ".repeat(statusCells - width(what))), ...marked(project, terms, mocha.text, selected),
    span(" ".repeat(projectCells - width(project))),
    ...marked(metadata, row.kind === "tool" || row.kind === "child" ? terms : [], mocha.muted)], background }];
}

function wrap(text: string, cells: number): string[] {
  const lines: string[] = [];
  let current = "", used = 0;
  for (const word of text.split(" ")) {
    if (current && used + width(word) + 1 > cells) {
      lines.push(current);
      current = "";
      used = 0;
    }
    if (current) { current += " "; used++; }
    for (const char of word) {
      const size = cellWidth(char);
      if (current && used + size > cells) {
        lines.push(current);
        current = "";
        used = 0;
      }
      current += size > cells ? "…" : char;
      used += Math.min(size, cells);
    }
  }
  return [...lines, current];
}

function paragraph(text: string, cells: number, color = mocha.muted): Line[] {
  return wrap(safe(text), cells).map((part) => line(part, color));
}

function details(row: HistoryRow, cells: number, comparing: boolean): Line[] {
  const lines: Line[] = [];
  const add = (text: string, color?: string) => lines.push(...paragraph(text, cells, color));
  const heading = (text: string) => lines.push(...paragraph(text, cells, mocha.text)
    .map((entry) => ({ parts: entry.parts.map((part) => ({ ...part, bold: true })) })));
  if (row.kind === "check") heading("Then · Check result as of completion only.");
  add(`Observed: ${observed(row.at)}`, mocha.text);
  if (row.kind === "check") {
    if (row.count !== undefined) add(`Tests passed: ${row.count}`, mocha.text);
    if (row.failed !== undefined) add(`Tests failed: ${row.failed}`, mocha.text);
    if (row.runner) add(`Runner: ${row.runner}`, mocha.text);
    if (row.freshness) add(`Evidence: ${row.freshness} at completion`, mocha.text);
    if (row.state === "timeout") add("Timeout · exit 124", mocha.peach);
    heading("Where");
  }
  add(`Project: ${row.project}`, mocha.text);
  add(`Task: ${row.task}`, mocha.text);
  add(`Kind, state: ${row.kind}, ${row.state}`, stateColor(row.state));
  if (row.kind === "fleet") {
    add(row.state === "unknown" || row.count === undefined
      ? "Active children: unavailable, not zero."
      : `Active children reported: ${row.count}${row.state === "partial" ? " (partial)" : ""}`, stateColor(row.state));
    if (row.omitted !== undefined) add(`Children omitted: ${row.omitted}`);
  }
  if (row.kind === "tool" && row.tool) add(`Tool: ${row.tool}`, mocha.text);
  for (const [label, value] of [["Session", row.session], ["Entry", row.entry], ["Reference", row.ref]])
    if (value !== undefined) add(`${label}: ${value}`);
  if (row.kind === "fleet" || row.kind === "child") {
    add("Fleet and outcome references are separate. A child no longer reported has not necessarily finished.");
  }
  if (row.kind === "tool") add("Which file and what was attempted are not saved.");
  if (row.kind === "tools") add("This does not say whether tools are held now. See the Agents tab for live state.");
  if (row.kind === "review") add("A checkpoint may since have been replaced or removed.");
  if (row.kind === "check") {
    if (!comparing) {
      lines.push(line(""));
      heading("Now · Not compared");
      add("Nothing here says whether the checkout still matches.");
      add(row.digest ? "v compares saved evidence. It never runs the check." : "No comparable saved evidence.");
    }
    add("A saved check is not an approval and does not cover later changes.");
  }
  return lines;
}

function comparisonLines(answer: Answer | undefined, cells: number): Line[] {
  let title: string, color: string, description: string;
  if (!answer) {
    title = "Comparing saved evidence…";
    color = mocha.yellow;
    description = "Reads the checkout; never reruns the check. Moving away stops it.";
  } else if (answer.result === "no evidence") {
    title = "No comparable saved evidence.";
    color = mocha.text;
    description = "The outcome is still what was observed then. Nothing was run.";
  } else {
    const time = clock(answer.at) + " UTC";
    switch (answer.result) {
      case "matched":
        title = `✓ Matched at ${time}`;
        color = mocha.green;
        description = "The checkout matched then. Later changes are not noticed. This is not an approval.";
        break;
      case "stale":
        title = `↺ STALE NOW · ${time}`;
        color = mocha.peach;
        description = "Checkout evidence changed since this check. The saved outcome has not changed.";
        break;
      case "unverified":
        title = `? Unverified · ${time}`;
        color = mocha.peach;
        description = "The checkout could not be compared. Treat the result as history only.";
        break;
      case "other checkout":
        title = `Other checkout · ${time}`;
        color = mocha.text;
        description = "Nothing was compared. Open the timeline from the check’s project and task.";
        break;
    }
    if (answer.result !== "other checkout") description += " Nothing was run.";
  }
  return [
    ...paragraph(title, cells, color).map((entry) => ({ ...entry, parts: entry.parts.map((part) => ({ ...part, bold: true })) })),
    ...paragraph(description, cells),
  ].map((entry) => ({ ...entry, background: mocha.base }));
}

function emptyLines(availability: Availability, total: number, cells: number): Line[] {
  if (availability === "unavailable") return [
    ...paragraph("⚠ Activity history unavailable.", cells, mocha.peach),
    ...paragraph("It could not be read. It may still hold observations.", cells),
  ];
  if (total) return [
    ...paragraph("No matching observations.", cells, mocha.text),
    ...paragraph(`${total} saved. Every word must match. A missing row proves nothing.`, cells),
  ];
  return availability === "disabled" ? [
    ...paragraph("Recording is off; no saved observations.", cells, mocha.text),
    ...paragraph("No observations is not the same as no activity.", cells),
  ] : [
    ...paragraph("No saved observations yet.", cells, mocha.text),
    ...paragraph("Only new events are recorded. This says nothing about earlier work.", cells),
  ];
}

function filterPrompt(query: string, editing: boolean, cells: number): Span[] {
  const text = safe(query);
  const room = Math.max(0, cells - (editing ? 3 : 2));
  let visible = fit(text, room);
  if (editing && width(text) > room && room > 0) {
    visible = "";
    let left = room - 1;
    for (const char of Array.from(text).reverse()) {
      left -= cellWidth(char);
      if (left < 0) break;
      visible = char + visible;
    }
    visible = "…" + visible;
  }
  return [span("/ ", mocha.title), span(visible), ...(editing ? [span("▏", mocha.title)] : [])];
}

function footerLines(shortcuts: string[], cells: number): Line[] {
  const rows: string[] = [];
  for (const item of shortcuts) {
    const prior = rows.at(-1);
    const combined = prior ? `${prior}  ${item}` : item;
    if (width(combined) > cells || !prior) rows.push(item);
    else rows[rows.length - 1] = combined;
  }
  return rows.map((text) => ({ ...line(text, mocha.muted), background: mocha.base }));
}

function ends(left: Span[], right: Span[], cells: number): Span[] {
  const room = Math.max(0, cells - spanWidth(right));
  const clipped = clip(left, Math.max(0, room - 1));
  return [...clipped, span(" ".repeat(Math.max(0, room - spanWidth(clipped)))), ...right];
}

function clip(parts: Span[], cells: number): Span[] {
  if (cells < 1) return [];
  if (spanWidth(parts) <= cells) return parts;
  const visible: Span[] = [];
  for (const part of parts) {
    const size = width(part.text);
    if (size >= cells) {
      visible.push({ ...part, text: fit(part.text + "…", cells) });
      break;
    }
    visible.push(part);
    cells -= size;
  }
  return visible;
}

function render({ parts, background = mocha.panel }: Line, cells: number, framed: boolean): string {
  const paint = ({ text, color = mocha.text, background: fill = background, bold }: Span) =>
    `\x1b[${bold ? 1 : 22};38;2;${rgb(color)};48;2;${rgb(fill)}m${text}`;
  const visible = clip(parts, cells);
  const edge = framed ? paint(span("│", mocha.title)) : "";
  return edge + visible.map(paint).join("") + paint(span(" ".repeat(cells - spanWidth(visible)))) + edge + RESET;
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

export async function showTimeline(
  load: () => HistoryView,
  compare: (row: HistoryRow, signal: AbortSignal) => Comparison | Promise<Comparison>,
): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return; // The CLI owns plain listing.
  const saved = tty("-g");
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  let left = false, alternate = false;
  const leave = () => { left = true; };
  // stty is a subprocess: don't spawn one for every idle read timeout.
  let size: [number, number] | undefined;
  const resized = () => { size = undefined; };
  process.on("SIGWINCH", resized);
  let pending: { controller: AbortController; answer?: Answer } | undefined;
  for (const signal of signals) process.on(signal, leave);
  try {
    // Timed reads distinguish a standalone Escape and allow resize redraws.
    tty("-icanon", "-echo", "-isig", "-ixon", "min", "0", "time", "1");
    alternate = true;
    process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?2004h");
    let index: { row: HistoryRow; search: string }[] = [], matches: HistoryRow[] = [];
    let selected: number | undefined, at = 0, top = 0, scroll = 0;
    let detail = false, query = "", editing: { query: string; selected?: number; top: number } | undefined;
    let answer: Answer | undefined, readAt: number | undefined;
    const invalidate = () => {
      pending?.controller.abort();
      pending = undefined;
      answer = undefined;
    };
    const filter = () => {
      const terms = searchTerms(query);
      matches = index.filter(({ search }) => terms.every((term) => search.includes(term))).map(({ row }) => row);
      at = Math.max(0, matches.findIndex((row) => row.id === selected));
      selected = matches[at]?.id ?? selected;
    };
    const reload = (): Availability => {
      const previous = index.find(({ row }) => row.id === selected)?.row;
      let snapshot: HistoryView | undefined;
      try { snapshot = load(); } catch { snapshot = undefined; }
      readAt = snapshot ? Date.now() : undefined;
      index = snapshot?.rows.map((row) => ({
        row: { ...row },
        search: [row.project, row.task, row.kind, row.state, row.session, row.entry, row.ref, row.tool, row.runner]
          .join(" ").toLowerCase(),
      })) ?? [];
      // IDs can be reused after the database is cleared.
      if (previous && !index.some(({ row }) => row.id === previous.id && row.at === previous.at &&
          row.project === previous.project && row.task === previous.task &&
          row.kind === previous.kind && row.state === previous.state)) {
        selected = undefined;
        detail = false;
      }
      filter();
      detail = detail && matches[at]?.id === previous?.id;
      scroll = 0;
      return snapshot ? (snapshot.enabled ? "enabled" : "disabled") : "unavailable";
    };
    let availability = reload();
    const keys = new TimelineKeys(), buffer = Buffer.alloc(512);
    let last = "";
    while (!left) {
      const [cols, rows] = size ??= terminalSize(0);
      const framed = cols >= 74 && rows >= 12;
      const cells = Math.max(1, cols - (framed ? 3 : 1));
      const rowsInside = rows - (framed ? 2 : 0);
      const stacked = cols < 74 && rowsInside >= 4;
      const row = matches[at];
      const comparing = Boolean(pending || answer);
      const terms = searchTerms(query);
      const title: Span = { text: ` ${detail && row ? safe(summary(row)) : "Activity history"} `,
        color: mocha.crust, background: mocha.title, bold: true };
      const notLive = { text: "Not live · UTC", bold: true };
      const header: Line[] = [{
        parts: ends([title, ...(framed && !detail ? [span("  Observed earlier, newest first", mocha.muted)] : [])],
          [notLive], cells), background: mocha.base,
      }];
      const off = availability === "disabled" ? [{ text: "Recording off", color: mocha.peach, bold: true }, span(" · ")] : [];
      const count = availability === "unavailable" ? "? saved" : query.trim()
        ? `${matches.length} of ${index.length} saved` : `${matches.length} saved`;
      const status = [...off, span(count, availability === "unavailable" ? mocha.peach : mocha.muted)];
      if (rowsInside >= 3) {
        let right = status;
        const filterRoom = cells - spanWidth(right) - 1;
        const filtering = Boolean(query || editing);
        if (framed && readAt !== undefined && cells >= 105 && !detail && !filtering) {
          right = [...right, span(`, read at ${clock(readAt)} UTC`, mocha.muted)];
        }
        if (detail && row) {
          header.push({ parts: ends([span(`${at + 1} of ${matches.length}`, mocha.muted)], right, cells) });
        } else if (filtering) {
          if (filterRoom >= 12) {
            header.push({ parts: ends(filterPrompt(query, Boolean(editing), filterRoom), right, cells) });
          } else {
            header.push({ parts: right });
            if (rowsInside >= 5) header.push({ parts: filterPrompt(query, Boolean(editing), cells) });
          }
        } else if (framed) {
          header.push({ parts: ends([span("/ Filter every project…", mocha.muted)], right, cells) });
        } else {
          header.push({ parts: row && availability === "enabled" ?
            ends(status, [span(`row ${at + 1}`, mocha.muted)], cells) : status });
        }
      }
      if (framed && row && !detail && rowsInside >= 12) {
        const [timeCells, statusCells, projectCells] = columns(cells);
        header.push(line(" " + "Observed, UTC".padEnd(timeCells) + "What".padEnd(statusCells) +
          "Project / task".padEnd(projectCells) + "Recorded with it", mocha.muted));
      }
      const close = detail ? "Esc back · q close" : "Esc/q close";
      const shortcuts = editing ? ["Enter keep", "Esc cancel this edit"] : detail
        ? [close, "Enter back", "j/k scroll", ...(row?.kind === "check" && !pending ? [answer ? "v again" : "v compare"] : []), "r refresh"]
        : [close, ...(row ? ["j/k ↑↓ move", "Enter details"] : []), "/ filter",
          ...(row?.kind === "check" && !pending ? [answer ? "v again" : "v compare"] : []),
          ...(row ? ["PgUp/Dn page"] : []),
          availability === "unavailable" ? "r try again" : "r refresh"];
      if (!editing) shortcuts.push(comparing ? "No rerun" : "Read only");
      const remaining = rowsInside - header.length;
      const rowHeight = stacked && !detail && row ? 2 : 1;
      const footRoom = remaining - rowHeight - Number(comparing && remaining > rowHeight + 1);
      const foot = footerLines(shortcuts, cells).slice(0, Math.max(0, Math.min(footRoom, remaining >= 9 ? 3 : 2)));
      const available = Math.max(0, remaining - foot.length);
      const comparison = comparing ? comparisonLines(answer, cells) : [];
      const result = comparison.slice(0, Math.max(0, available - rowHeight));
      const height = available - result.length;
      const page = Math.max(1, Math.floor(height / rowHeight));
      let body: Line[];
      let detailEnd = 0, detailPage = height;
      if (detail && row) {
        const all = details(row, cells, comparing);
        if (all.length > height && height > 2) detailPage--;
        detailEnd = Math.max(0, all.length - detailPage);
        scroll = Math.min(scroll, detailEnd);
        body = all.slice(scroll, scroll + detailPage);
        if (detailPage < height) body.push(line(scroll < detailEnd ? "↓ more" : "↑ earlier", mocha.muted));
      } else if (row) {
        top = Math.max(0, Math.min(top, matches.length - page, at));
        if (at >= top + page) top = at - page + 1;
        body = matches.slice(top, top + page).flatMap((entry) => listing(entry, cells, entry.id === selected, stacked, terms));
        if (framed && !editing && !comparing && height - body.length >= 3) {
          body.push(line(""), ...paragraph(availability === "disabled"
            ? "Recording is off. Nothing new is being added."
            : `These are observations, not a full record. A missing row proves nothing. Up to ${MAX_ROWS.toLocaleString("en-US")} from the last ${MAX_DAYS} days.`, cells),
            ...paragraph("This list does not update itself. For live activity, use the top bar or Ctrl-S f.", cells));
        }
      } else {
        body = emptyLines(availability, index.length, cells);
      }
      const screen = framed ? [line("┌" + "─".repeat(cells) + "┐", mocha.title)] : [];
      const resultAtTop = !framed;
      screen.push(...header, ...(resultAtTop ? result : []), ...body.slice(0, height), ...(!resultAtTop ? result : []));
      while (screen.length < rowsInside + (framed ? 1 : 0) - foot.length) screen.push(line(""));
      screen.push(...foot);
      if (framed) screen.push(line("└" + "─".repeat(cells) + "┘", mocha.title));
      const frame = screen.map((entry, i) => {
        const border = framed && (i === 0 || i === rows - 1);
        return render(entry, cells + (border ? 2 : 0), framed && !border);
      }).join("\r\n");
      if (frame !== last) {
        process.stdout.write("\x1b[H\x1b[2J" + frame);
        last = frame;
      }
      // Consume queued navigation before publishing a completed comparison.
      const read = fs.readSync(0, buffer, 0, buffer.length, null);
      for (const { key, pasted } of keys.read(buffer.subarray(0, read))) {
        if (!pasted && (key === "\x03" || key === "\x04")) { leave(); break; }
        if (editing) {
          if (!pasted && key === "\x1b") {
            ({ query, selected, top } = editing);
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
          editing = { query, selected, top };
          detail = false;
        } else if (key === "\r" || key === "\n" || key === "\x1b") {
          invalidate();
          detail = !detail && Boolean(matches[at]);
          scroll = 0;
        } else if (key === "v" && matches[at]?.kind === "check" && !pending) {
          const check = matches[at];
          answer = check.digest ? undefined : { result: "no evidence" };
          if (check.digest) {
            const request = pending = { controller: new AbortController() };
            // Never attach a late answer to a different row.
            void (async () => {
              try {
                const result = await compare({ ...check }, request.controller.signal);
                if (pending === request) pending.answer = { result, at: Date.now() };
              } catch {
                if (pending === request) pending.answer = { result: "unverified", at: Date.now() };
              }
            })();
          }
        } else {
          const step = detail ? Math.max(1, detailPage) : page;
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
      if (!read && pending?.answer) {
        answer = pending.answer;
        pending = undefined;
      }
      if (!left) await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally {
    pending?.controller.abort();
    process.off("SIGWINCH", resized);
    try { tty(saved); }
    finally {
      for (const signal of signals) process.off(signal, leave);
      if (alternate) process.stdout.write(RESET + "\x1b[?2004l\x1b[?25h\x1b[?1049l");
    }
  }
}
