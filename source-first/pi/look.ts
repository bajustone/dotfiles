/** How the conversation looks. Display only: never changes messages, tools or settings. */
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import {
  AssistantMessageComponent, type ExtensionAPI, type ExtensionContext, ExtensionSelectorComponent, formatReadLineRange, renderDiff,
  type Theme, ToolExecutionComponent, type ToolRenderers, UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
  type Component, Container, isViewportTUI, Markdown, ScrollView, sliceByColumn, Spacer, stripTerminalSequences,
  type TUI, TuiAltScreen, type TuiMouseEvent, truncateToWidth, visibleWidth, VStack, wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Checkout, type Name } from "./checkout.ts";
import { type Said, type Worked } from "./worked.ts";
import { type Color, DIVIDER, fill, icon, question, route, surfaces as rgb, tail } from "./modal.ts";

type Data = Record<string, unknown>;
type Draw = NonNullable<ToolRenderers["renderCall"]>;
type Context = Parameters<Draw>[2];
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
const object = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown) => typeof v === "string" ? v : "";

// Text from tools and models: no escape sequences, control or bidi characters.
const hidden = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const clean = (s: string) => stripTerminalSequences(s).replace(/\r\n/g, "\n").replace(hidden, " ").replace(/\t/g, "   ");
const flat = (s: string) => clean(s.slice(0, 4000)).trim().replace(/ *\n\s*/g, " ↵ ");
// Lines from Pi's and extensions' renderers keep colours and whole links and images, and nothing else that
// moves or commands a terminal. An image also needs the plain cursor steps around it.
const picture = /\x1b_G[^\x07\x1b]*\x1b\\|\x1b\]1337;(?:File|MultipartFile|FilePart|FileEnd)\b[^\x07\x1b]*(?:\x07|\x1b\\)/;
const image = (line: string) => picture.test(line);
const allowed = String.raw`\x1b\[[0-9;:]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)`;
const other = String.raw`[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]`;
const plainRow = new RegExp(`(${allowed})|${other}`, "g");
const imageRow = new RegExp(`(${allowed}|${picture.source}|\\x1b\\[\\d{0,3}[ABCD])|${other}`, "g");
const safe = (line: string) => line.replace(image(line) ? imageRow : plainRow, (_, keep) => keep ?? "");
const blank = (line: string) => !stripTerminalSequences(line).trim();
const nothing: string[] = []; // one array, so an unchanged row stays unchanged for Pi's line cache
function trim(lines: readonly string[]) {
  let from = 0, to = lines.length;
  while (from < to && blank(lines[from])) from++;
  while (to > from && blank(lines[to - 1])) to--;
  return lines.slice(from, to);
}
// Quieter than muted: icons, tool names and line numbers.
const SUBTLE: Color = "dim";
const ink = (color: keyof typeof rgb, text: string) => `\x1b[38;2;${rgb[color]}m${text}\x1b[39m`;
const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
/** One glyph for what runs. The rows turn once a second, with their clocks. */
export const spin = (step = 1000) => SPINNER[Math.floor(Date.now() / step) % SPINNER.length];
export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? s + "s" : Math.floor(s / 60) + "m " + s % 60 + "s";
}
const CLIP = "\uf0c6";

/** Pi's diff with its line numbers and signs in columns, on the surface of what they say. */
function patch(diff: string, width: number) {
  const t = theme();
  const text = t.getFgAnsi("text");
  return renderDiff(clean(diff)).split("\n").flatMap(line => {
    const plain = stripTerminalSequences(line);
    const head = /^([+\- ])( *\d+) /.exec(plain);
    if (!head) return wrapTextWithAnsi(t.fg(SUBTLE, plain.trim() === "..." ? "  …" : plain), width);
    const [{ length }, side, number] = head;
    const gutter = number.length + 4;
    if (width - gutter < 8) return wrapTextWithAnsi(line, width);
    let code = sliceByColumn(line, length, Math.max(0, visibleWidth(line) - length));
    if (side === " ") return hang(code, t.fg(SUBTLE, " " + number) + "   ", gutter, width);
    const color: Color = side === "+" ? "toolDiffAdded" : "toolDiffRemoved";
    const own = t.getFgAnsi(color), paper = `\x1b[48;2;${rgb[side === "+" ? "added" : "removed"]}m`;
    const words = side === "+" ? text : own;
    // Pi inverts the words that changed.
    code = words + code.replaceAll(own, words).replace(/\x1b\[7m/g, own.replace("[38;", "[48;") + `\x1b[38;2;${rgb.crust}m`)
      .replace(/\x1b\[27m/g, paper + words);
    return hang(code, t.fg("muted", " " + number) + " " + t.fg(color, side === "+" ? "+" : "−") + " ", gutter, width)
      .map(row => paper + row + "\x1b[39m" + " ".repeat(Math.max(0, width - visibleWidth(row))) + "\x1b[49m");
  });
}
/** Wrapped code stays right of the line numbers. */
const hang = (code: string, first: string, gutter: number, width: number) =>
  wrapTextWithAnsi(code, width - gutter).map((part, i) => (i ? " ".repeat(gutter) : first) + part);
const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

/** One sunken row: a coloured bar, the text, and the background up to the edge. */
function strip(bar: string, text: string, width: number, left: number, right: number, bg: string) {
  if (image(text)) return safe(text);
  const room = Math.max(1, width - left - right - 3);
  let line = safe(text);
  if (visibleWidth(line) > room) line = truncateToWidth(line, room, "…");
  // A reset inside the text would also end the background.
  return " ".repeat(left) + bg + bar + " " + line.replace(/\x1b\[(?:0|49)?m/g, reset => reset + bg)
    + " ".repeat(Math.max(0, room - visibleWidth(line)) + 1) + "\x1b[49m";
}

const path = (a: Data) => string(a.path ?? a.file_path);
const search = (a: Data) => string(a.pattern) + (path(a) ? " in " + path(a) : "") + (a.glob ? " · " + string(a.glob) : "");
const range = (a: Data) => path(a) + formatReadLineRange(a.offset, a.limit);
/** Pi's own tools by what they are about. Everything else introduces itself through its renderer. */
const own: Record<string, (a: Data) => string> = {
  read: range, edit: path, write: path, ls: a => path(a) || ".", grep: search, find: search,
  bash: a => string(a.command), powershell: a => string(a.command),
};
const files = ["read", "edit", "write", "ls"];
const shells = ["bash", "powershell"];
const telling = ["path", "file_path", "command", "query", "url", "pattern", "name", "agent", "task", "action", "prompt", "message", "code"];

// Calls started in this run. A resumed or exported call without a result must not claim to be running.
const running = new Map<string, { at: number; about: string }>();
/** What a call is about, in one line, before anything has drawn it. */
function subject(name: string, args: unknown) {
  const a = object(args) ? args : {};
  const about = own[name]?.(a) ?? string(a[telling.find(k => string(a[k]).trim()) ?? ""]);
  return flat(shells.includes(name) ? about : name + " " + about);
}

/** One tool call: Pi asks for its call and its result separately, but the first line needs both. */
class Row implements Component {
  args: Data = {};
  theme!: Theme;
  context!: Context;
  call?: Component;
  body?: Component;
  result?: Result;
  partial = true;
  broken = false;
  /** Where the subject ends on the first line; facts follow it. */
  edge = 0;
  /** The cells of the icon and of the name, and where the subject starts after that. */
  mark = 3;
  margin = 6;
  at = 10;
  private above = 0; // blank rows dropped from the top of the extension's drawing
  private version = 0;
  private drawn?: { key: string; lines: string[] };
  private boxed?: { key: string; lines: string[] };
  private named?: { args: unknown; name: string; about: string; more: boolean };

  constructor(private name: string, private base?: ToolRenderers) {}

  // Pi redraws everything, for a new theme or because an extension changed what it drew earlier.
  invalidate() {
    this.version++;
    this.call?.invalidate?.();
    this.body?.invalidate?.();
  }

  updateCall(args: unknown, theme: Theme, context: Context) {
    if (this.context?.argsComplete !== context.argsComplete) this.named = undefined;
    Object.assign(this, { args: object(args) ? args : {}, theme, context });
    // Always run Pi's or the extension's renderer: it owns timers, previews and live state.
    try { this.call = this.base?.renderCall?.(args, theme, { ...context, lastComponent: this.call }); }
    catch { this.call = undefined; }
    this.version++;
  }

  updateResult(result: Result, partial: boolean, theme: Theme, context: Context) {
    Object.assign(this, { result, partial, theme, context });
    try {
      this.body = this.base?.renderResult?.(result, { expanded: context.expanded, isPartial: partial }, theme,
        { ...context, lastComponent: this.body });
    } catch { this.body = undefined; }
    this.version++;
  }

  private get live() { return !this.done && running.has(this.context.toolCallId); }
  private get done() { return !!this.result && !this.partial; }
  private key(width: number) { return [this.version, width, this.live && Math.floor(Date.now() / 1000)].join(); }

  private text() {
    const blocks = this.result?.content ?? [];
    return clean(blocks.map(b => b.type === "text" ? b.text ?? "" : b.type === "image" ? "[image]" : "").join("\n")).trimEnd();
  }

  private title() {
    if (this.named?.args === this.args) return this.named;
    let name = this.name, about = own[name]?.(this.args) ?? "", more = false;
    if (files.includes(name) || own[name] === search) {
      const { cwd } = this.context;
      about = about.replace(cwd + "/", "").replace(homedir() + "/", "~/");
    }
    if (!own[name]) {
      // The first line an extension draws for its call names it best: "subagent reviewer", "web_search \"tmux\"".
      let lines: readonly string[] = [];
      try { lines = trim(this.call?.render(1000) ?? []); } catch { /* described from its arguments below */ }
      const first = flat(lines[0] ?? "");
      more = lines.length > 1;
      const mcp = name.startsWith("mcp__") && /^[^\s=]+\/[^\s=]+(?= |$)/.exec(first);
      if (mcp) name = mcp[0];
      about = first.startsWith(name) ? first.slice(name.length).trim() : first;
      if (!about) {
        const key = telling.find(k => string(this.args[k]).trim());
        about = key ? string(this.args[key])
          : Object.entries(this.args).map(([k, v]) => k + "=" + (JSON.stringify(v) ?? v)).join(" ");
      }
      const label = string(this.args.label).trim(); // what a subagent run is for
      if (label && !about.includes(label)) about += " · " + label;
    }
    return this.named = { args: this.args, name: flat(name), about: flat(about), more };
  }

  /** What the first line may have to cut short: the command as it was typed, or the whole path. */
  get subject() {
    const { name, about } = this.title();
    return own[this.name] ? clean(own[this.name](this.args)).trim() : name + " " + about;
  }

  private diff() {
    const details = this.result?.details as Data | undefined;
    if (this.done) return this.context.isError ? "" : string(details?.diff);
    // Pi works out an edit's diff before it runs, for whoever has to approve it.
    const state = this.context.state as { callComponent?: { preview?: { diff?: unknown } } };
    return string(state.callComponent?.preview?.diff);
  }

  /** Short facts at the right of the first line, most useful first. */
  private facts() {
    const fg = this.theme.fg.bind(this.theme);
    const facts: string[] = [];
    if (this.name === "edit") {
      const diff = this.diff().split("\n");
      const added = diff.filter(l => l[0] === "+").length, removed = diff.filter(l => l[0] === "-").length;
      const parts = [added && fg("success", "+" + added), removed && fg("error", "−" + removed)].filter(Boolean);
      if (parts.length) facts.push(parts.join(" "));
    } else if (this.name === "write" && string(this.args.content) && !(this.done && this.context.isError)) {
      // What a write replaced is not recorded, so do not claim removed lines.
      facts.push(fg("success", "+" + string(this.args.content).replace(/\n$/, "").split("\n").length));
    }
    if (this.done && shells.includes(this.name)) {
      const code = !this.context.isError ? "0" : /Command exited with code (\d+)\s*$/.exec(this.text())?.[1];
      if (code) facts.push(fg(this.context.isError ? "error" : "muted", "exit " + code));
    }
    if (this.done && !this.context.isError && /^(select|confirm|question|ask)/.test(this.name)) {
      const answer = this.text().trim();
      if (answer && !answer.includes("\n") && visibleWidth(answer) <= 40) facts.push(fg("text", answer));
    }
    // What you answered in a planning question stays readable in the chat.
    const brief = this.done && this.name.startsWith("plan_") ? string((this.result?.details as Data | undefined)?.brief) : "";
    if (brief) facts.push(fg("text", truncateToWidth(flat(brief), 36, "…")));
    const { truncation } = (this.result?.details ?? {}) as { truncation?: { truncated?: boolean } };
    if (this.done && truncation?.truncated) facts.push(fg("warning", "cut short"));
    const started = running.get(this.context.toolCallId);
    const ms = this.done ? this.context.durationMs : started && Date.now() - started.at;
    if (ms !== undefined && ms >= 1000) {
      facts.push(this.done ? fg("muted", ms < 60000 ? (ms / 1000).toFixed(1) + "s" : elapsed(ms)) : fg("syntaxType", elapsed(ms)));
    }
    return facts;
  }

  /** While collapsed: why it failed, or what it is doing. Says how much more there is. */
  private excerpt(width: number) {
    if (!this.result || this.done && !this.context.isError || this.boxedLive()) return [];
    const lines = this.text().split("\n").map(l => l.trim()).filter(Boolean);
    const said = lines.filter(l => !/^Command exited with code \d+$/.test(l));
    const failed = this.done;
    const line = failed ? said.find(l => /error|fail|fatal|exception|not found|denied|cannot|could not|panic|timed out/i.test(l)) ?? said[0]
      : said.at(-1);
    if (!line) return [];
    const rest = said.length - 1;
    const left = this.margin + this.at;
    const room = Math.max(1, width - left - this.context.outputPad - 1);
    const note = rest > 0 ? " · " + count(rest, "more line") : "";
    const rows = failed ? wrapTextWithAnsi(line, room) : [truncateToWidth(line, Math.min(room, Math.max(8, room - visibleWidth(note))), "…")];
    const cut = rows.length > 4;
    const shown = rows.slice(0, 4).map(r => this.theme.fg(failed ? "error" : "muted", r));
    if (cut) shown[3] = truncateToWidth(shown[3], room - 1, "") + this.theme.fg("error", "…");
    if (note && visibleWidth(shown.at(-1)!) + visibleWidth(note) <= room) shown[shown.length - 1] += this.theme.fg("muted", note);
    else if (note) shown.push(...wrapTextWithAnsi(this.theme.fg("muted", note.slice(3)), room));
    return shown.map(r => " ".repeat(left) + r);
  }

  /** Tools that draw their own progress (subagents, codemode, dialogs) keep it on screen while they work. */
  private boxedLive() { return !this.done && !own[this.name] && !!this.body; }

  /** The call itself, when the first line cannot hold it: a long command, a script, a file, a proposed edit. */
  private callLines(width: number, cut: boolean) {
    const { name, theme, args } = this;
    if (name === "edit" && !this.done && this.diff()) return patch(this.diff(), width);
    if (name === "write") {
      const lines = this.call?.render(width) ?? [];
      const body = lines.findIndex(blank);
      return body < 0 ? [] : trim(lines.slice(body));
    }
    if (own[name]) return cut || /\n/.test(string(args.command).trim())
      ? wrapTextWithAnsi((shells.includes(name) ? theme.fg("muted", "$ ") : "") + clean(own[name](args)).trim(), width) : [];
    if (this.call) {
      const lines = trim(this.call.render(width));
      const { name: shown, more } = this.title();
      if (!cut && !more) return [];
      return flat(lines[0] ?? "") === shown ? trim(lines.slice(1)) : lines;
    }
    return Object.entries(args).flatMap(([key, value]) => wrapTextWithAnsi(
      theme.fg("muted", key + ": ") + clean(typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value)), width));
  }

  private resultLines(width: number) {
    const { theme, name } = this;
    const raw = () => this.text() ? wrapTextWithAnsi(this.text(), width).map(l => theme.fg(this.context.isError ? "error" : "toolOutput", l))
      : [theme.fg("muted", this.done ? "No output." : "No output yet.")];
    if (name === "edit" && this.done && this.diff()) return patch(this.diff(), width);
    if (name === "edit" || !this.body) return raw();
    try {
      const drawn = this.body.render(width);
      this.above = Math.max(0, drawn.findIndex(line => !blank(line)));
      let lines = trim(drawn);
      // Pi ends shell output with the time it took; the first line has it.
      const took = /(?:^|\n) *Took [\d.hms ]+$/;
      if (shells.includes(name) && this.done && took.test(flat(lines.at(-1) ?? "")) && !took.test(this.text())) lines = trim(lines.slice(0, -1));
      return lines.length ? lines : raw();
    } catch { return raw(); }
  }

  /** Cells for text in the inset under the first line. */
  private room(width: number) { return Math.max(1, width - this.mark - this.context.outputPad - 4); }
  private box(lines: string[], width: number) {
    const { theme, context: { outputPad: pad } } = this;
    const bar = `\x1b[38;2;${rgb.edge}m▎\x1b[39m`;
    return lines.map(l => strip(bar, l, width, this.mark, pad + 1, `\x1b[48;2;${rgb.mantle}m`));
  }

  render(width: number) {
    const key = this.key(width);
    if (this.drawn?.key === key) return this.drawn.lines;
    const { theme, context } = this;
    const { outputPad: pad, expanded } = context;
    const fg = theme.fg.bind(theme);
    const { name, about } = this.title();
    const paper = context.executionStarted && !this.result && !this.live; // an HTML export, where nothing unfolds this line
    const failed = this.done && context.isError;
    const mark = failed ? fg("error", "✗") : this.live ? fg("syntaxType", spin()) : fg(SUBTLE, this.done ? icon(name) : "·");
    // Subjects share a column while there is room for one.
    const tiny = width < 44;
    this.mark = pad + (tiny ? 0 : 2);
    this.margin = this.mark + (tiny ? 2 : 3);
    const inner = Math.max(8, width - this.mark - pad - 1);
    const title = truncateToWidth(name, Math.max(4, Math.floor(inner / 2)), "…");
    this.at = Math.max(tiny ? 0 : 8, visibleWidth(title)) + (width < 60 ? 1 : 2);
    const lead = this.margin - this.mark + this.at;
    const facts = this.facts();
    let right = "", room = 0;
    do {
      right = [facts.join("   "), paper ? "" : fg(SUBTLE, expanded ? "▾" : "▸")].filter(Boolean).join("  ");
      room = inner - lead - visibleWidth(right) - 2;
    } while (room < Math.min(16, visibleWidth(about)) && facts.pop()); // the subject before the facts
    room = Math.max(0, room);
    const cut = visibleWidth(about) > room;
    const subject = files.includes(this.name) ? tail(about, room) : truncateToWidth(about, room, "…");
    const loud = failed || this.live;
    const left = mark + " ".repeat(this.margin - this.mark - 1) + fg(this.live ? "syntaxType" : "toolTitle", title)
      + " ".repeat(this.at - visibleWidth(title)) + fg(loud ? "text" : "muted", subject);
    this.edge = this.mark + Math.min(inner, visibleWidth(left));
    const lines = [" ".repeat(this.mark) + truncateToWidth(left + " ".repeat(Math.max(1, inner - visibleWidth(left) - visibleWidth(right))) + right, inner, "")];
    if (expanded) {
      let call: string[] = [];
      try { call = this.callLines(this.room(width), cut); } catch { /* the first line still names the call */ }
      if (call.length && this.result) call.push("");
      for (const line of this.box(call, width)) lines.push(line);
    } else for (const line of this.excerpt(width)) lines.push(line);
    this.drawn = { key, lines };
    return lines;
  }

  /** The result half, sunken under the first line. */
  readonly output: Component = {
    render: width => {
      if (!this.context.expanded && !this.boxedLive()) return nothing;
      const key = this.key(width);
      if (this.boxed?.key !== key) {
        this.boxed = { key, lines: this.box(this.resultLines(this.room(width)), width) };
      }
      return this.boxed.lines;
    },
    invalidate: () => { this.version++; this.body?.invalidate?.(); },
    // An extension's own controls keep working inside the frame; other clicks fold the row, as everywhere.
    handleMouse: event => {
      return this.body?.handleMouse?.({ ...event, x: event.x - this.mark - 2, y: event.y + this.above, width: this.room(event.width) });
    },
  };
}

const ROW = Symbol.for("source-first.row");
function tools(pi: ExtensionAPI) {
  pi.on("tool_execution_start", e => { running.set(e.toolCallId, { at: Date.now(), about: subject(e.toolName, e.args) }); });
  pi.on("tool_execution_end", e => { running.delete(e.toolCallId); });
  for (const event of ["session_start", "agent_settled"] as const) pi.on(event as "agent_settled", () => running.clear());
  pi.registerToolRenderer((name, next) => {
    const base = next();
    const rowOf = (context: Context) => (context.state as { [ROW]?: Row })[ROW] ??= new Row(name, base);
    // If this file fails, both halves of the call fall back to Pi's own drawing, or at least to plain text.
    const guard = (context: Context, mine: (row: Row) => Component, theirs: () => Component | undefined, plain: () => string): Component => {
      let component: Component | undefined;
      const row = rowOf(context);
      try { component = mine(row); } catch { row.broken = true; }
      return {
        render: width => {
          try { if (component && !row.broken) return component.render(width); } catch { row.broken = true; }
          try { const other = theirs(); if (other) return other.render(width).map(safe); } catch { /* theirs fails too */ }
          return wrapTextWithAnsi(clean(plain()), Math.max(1, width));
        },
        invalidate: () => component?.invalidate(),
        handleMouse: event => component?.handleMouse?.(event),
      };
    };
    return {
      renderShell: "self",
      renderCall: (args, theme, context) => guard(context,
        row => { row.updateCall(args, theme, context); return row; },
        () => base?.renderCall?.(args, theme, { ...context, lastComponent: undefined }), () => name),
      renderResult: (result, options, theme, context) => guard(context,
        row => { row.updateResult(result, options.isPartial, theme, context); return row.output; },
        () => base?.renderResult?.(result, options, theme, { ...context, lastComponent: undefined }),
        () => result.content.map(part => part.type === "text" ? part.text ?? "" : "").join("\n")),
    };
  });
}

// Pi has no hook for the frame of messages or the gap between calls, so its components are wrapped once per
// process. A reload replaces what the wrapper calls. Whatever does not have the expected shape keeps Pi's look.
type Wrapped = (self: any, original: (...args: any[]) => any, args: any[]) => any;
const host = ((globalThis as any)[Symbol.for("source-first.look")] ??= { wrapped: {} }) as {
  wrapped: Record<string, Wrapped>; chat?: Container; expanded?: () => boolean;
  /** Whether the keys go to this pane: what is raised in it is lighter then. */
  lit?: () => boolean;
  place?: (path: string) => boolean;
  frame?: (screen: string[]) => string[];
};
const lit = () => { try { return host.lit?.() !== false; } catch { return true; } };
export function wrap(type: { prototype: any }, key: string, mine: Wrapped) {
  const method = key.split(".")[1];
  const original = type.prototype?.[method];
  if (typeof original !== "function") return;
  if (!host.wrapped[key]) type.prototype[method] = function (...args: any[]) {
    try { return host.wrapped[key](this, (...a) => original.apply(this, a), args); } catch { return original.apply(this, args); }
  };
  host.wrapped[key] = mine;
}
const theme = () => (globalThis as any)[Symbol.for("@earendil-works/pi-coding-agent:theme")] as Theme;

type Attachment = { kind: string; label: string; lines?: number };
const ATTACHED = "[Source context]\n\n";
/** Split a message at the block context.ts appends, only when every byte of that block is accounted for. */
function attached(text: string): { said: string; items: Attachment[] } | undefined {
  const at = text.startsWith(ATTACHED) ? 0 : text.indexOf("\n\n" + ATTACHED);
  if (at < 0) return;
  let rest = text.slice(at).trimStart().slice(ATTACHED.length);
  const items: Attachment[] = [];
  while (rest) {
    const head = /^(Reference|Snapshot|Patch|Plan step|Plan): ([^\n]+)(?:\n|$)/.exec(rest);
    if (!head) return;
    rest = rest.slice(head[0].length);
    const item: Attachment = { kind: { Reference: "path", Snapshot: "code", Patch: "patch", "Plan step": "step", Plan: "plan" }[head[1]]!, label: head[2] };
    if (head[1].startsWith("Plan")) rest = rest.replace(/^[^`\n][^\n]*\n/, ""); // what Pi should do with it
    if (head[1] !== "Reference") {
      const fence = /^(`{3,})(?:diff)?(?=\n)/.exec(rest);
      const end = fence ? rest.indexOf("\n" + fence[1], fence[0].length) : -1;
      if (!fence || end < 0) return;
      item.lines = rest.slice(fence[0].length + 1, Math.max(end, fence[0].length + 1)).split("\n").length;
      rest = rest.slice(end + 1 + fence[1].length);
      if (rest && !rest.startsWith("\n")) return;
    }
    items.push(item);
    if (rest) rest = rest.replace(/^\n+/, "");
  }
  return items.length ? { said: text.slice(0, at), items } : undefined;
}

class You implements Component {
  private drawn?: { width: number; lit: boolean; lines: string[] };
  private readonly parts;
  private readonly said: Component;
  private open = false;

  constructor(text: string, private pad: number, markdown: (text: string) => Component) {
    this.parts = attached(text);
    this.whole = () => markdown(text);
    this.said = markdown(this.parts?.said ?? text);
    try { this.open = !!host.expanded?.(); } catch { /* a replaced session */ }
  }
  private readonly whole: () => Component;

  /** Whether a row ends in a fold mark. */
  get folds() { return !!this.parts; }
  setExpanded(open: boolean) {
    this.open = open;
    this.drawn = undefined;
  }
  invalidate() {
    this.said.invalidate();
    this.drawn = undefined;
  }
  handleMouse(event: TuiMouseEvent) {
    if (!this.parts || event.type !== "click" || event.button !== "left") return undefined;
    this.setExpanded(!this.open);
    return { handled: true };
  }

  render(width: number) {
    const on = lit();
    if (this.drawn?.width !== width || this.drawn.lit !== on) {
      let lines: string[];
      try { lines = this.draw(width, on); } catch { lines = [...this.whole().render(width)]; }
      this.drawn = { width, lit: on, lines };
    }
    return this.drawn.lines;
  }

  private draw(width: number, on: boolean) {
    const t = theme();
    const fg = t.fg.bind(t);
    const { pad, parts } = this;
    const across = Math.max(3, width - pad);
    const room = Math.max(1, across - pad - 3 - (parts ? 2 : 0));
    const lines = trim((parts && this.open ? this.whole() : this.said).render(room));
    let fold = 0;
    if (parts && !this.open) {
      fold = lines.length;
      for (const { kind, label, lines: n } of parts.items) {
        const planned = kind === "step" || kind === "plan";
        const [, file, state] = planned ? ["", clean(label), ""] : /^(.*?)( \(.*\))?$/.exec(clean(label))!;
        const space = room - 3 - kind.length - 2 - visibleWidth(state ?? "");
        const size = n ? "  " + count(n, "line") : "";
        const fits = space - size.length >= Math.min(12, visibleWidth(file));
        const wide = fits ? space - size.length : space;
        const shown = planned ? truncateToWidth(file, wide, "…") : tail(file, wide), name = planned ? 0 : shown.lastIndexOf("/") + 1;
        lines.push(fg("muted", CLIP + "  " + kind + "  " + shown.slice(0, name)) + fg("text", shown.slice(name)) + fg("muted", (state ?? "") + (fits ? size : "")));
      }
    }
    const surface = on ? "panel" : "base";
    const edge = (half: string) => " ".repeat(pad) + ink(surface, half.repeat(across));
    // Half a row of air above and below, drawn with the surface as ink.
    return [edge("▄"), ...lines.map((line, i) => {
      if (image(line)) return safe(line);
      const row = (i ? "  " : t.bold(fg("accent", "›")) + " ") + safe(line);
      const end = parts && i === fold ? fg("muted", this.open ? "▾" : "▸") : "";
      return " ".repeat(pad) + fill(surface, end ? row + " ".repeat(Math.max(1, across - visibleWidth(row) - pad - 2)) + end : row, across);
    }), edge("▀")];
  }
}

// A file with a line, as F9 would open it. Escape sequences are matched first, so none is changed.
const NAMED = /(\x1b\[[0-9;:]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))|([\w@.+~-]+(?:\/[\w@.+~$()[\]-]+)*\.\w+):\d+(?:[–-]\d+)?/g;
function places(line: string) {
  if (!host.place || !line.includes(":")) return line;
  const blue = theme().getFgAnsi("mdLink");
  let color = "\x1b[39m";
  return line.replace(NAMED, (all, code: string | undefined, path: string) => {
    if (code) {
      if (/^\x1b\[(?:38;|39m|0?m)/.test(code)) color = code.startsWith("\x1b[38") ? code : "\x1b[39m";
      return all;
    }
    return host.place!(path) ? blue + all + color : all;
  });
}
/** Whether a name is a file of this checkout. */
function finder(cwd: string) {
  const known = new Map<string, boolean>();
  let root: string | undefined;
  return (name: string) => {
    if (!known.has(name)) {
      let found = false;
      try {
        root ??= realpathSync(cwd);
        const real = realpathSync(resolve(root, name));
        found = real.startsWith(root + sep) && statSync(real).isFile();
      } catch { /* not here */ }
      known.set(name, found);
    }
    return known.get(name)!;
  };
}

/** The text of one reply, hung from a π so it lines up with your own. */
class Reply implements Component {
  private drawn?: { source: readonly string[]; mark: string; lines: string[] };
  constructor(private text: Component, private pad: number, readonly first: boolean) {}
  invalidate() {
    this.text.invalidate?.();
    this.drawn = undefined;
  }
  render(width: number) {
    const source = this.text.render(Math.max(1, width - 2));
    const mark = this.first ? theme().bold(theme().fg("toolTitle", "π")) + " " : "  ";
    if (this.drawn?.source === source && this.drawn.mark === mark) return this.drawn.lines;
    const margin = " ".repeat(this.pad);
    const lines = source.map((line, i) => image(line) ? safe(line)
      : margin + (i ? "  " : mark) + places(this.bullet(safe(line.startsWith(margin) ? line.slice(this.pad) : line))));
    this.drawn = { source, mark, lines };
    return lines;
  }
  private bullet(line: string) {
    const bullet = /^(\x1b\[[0-9;:]*m)*(\s*)([•▪◦*-])(?= )/.exec(line);
    return bullet ? line.slice(0, bullet[0].length - 1) + theme().getFgAnsi("toolTitle") + bullet[3] + "\x1b[39m" + line.slice(bullet[0].length)
      : line;
  }
}

const PLACE = Symbol("place");
/** Whether the row above this call is another closed call, so the two can touch. */
function follows(self: any) {
  const list: any[] | undefined = host.chat?.children;
  if (!list) return false;
  if (list[self[PLACE]] !== self) list.forEach((child, i) => { child[PLACE] = i; });
  if (list[self[PLACE]] !== self) return false;
  for (let i = self[PLACE] - 1; i >= 0; i--) {
    const above = list[i];
    if (above instanceof ToolExecutionComponent) {
      const { hideComponent, imageComponents, expanded } = above as any;
      if (!hideComponent) return imageComponents?.length === 0 && !expanded;
    } else if (!(above instanceof AssistantMessageComponent && (above as any).contentContainer?.children.length === 0)) return false;
  }
  return false;
}

function messages() {
  wrap(UserMessageComponent, "user.rebuild", (self, original) => {
    original();
    const markdown = self.children[0];
    if (self.children.length !== 1 || !(markdown instanceof Markdown) || typeof self.text !== "string" || !theme()) return;
    const { defaultTextStyle, options } = markdown as any;
    if (typeof options?.transform !== "function" || typeof defaultTextStyle?.bgColor !== "function") return;
    const you = new You(self.text, self.outputPad, text => new Markdown(text, 0, 0, self.markdownTheme, { ...defaultTextStyle, bgColor: undefined }, options));
    self.clear();
    self.addChild(you);
  });
  // Ctrl-O reaches every chat row that has this method.
  const user = UserMessageComponent.prototype as any;
  user.setExpanded ??= function (open: boolean) { this.children[0]?.setExpanded?.(open); };

  const replies = new WeakMap<Component, Reply>();
  wrap(AssistantMessageComponent, "assistant.updateContent", (self, original, args) => {
    original(...args);
    const { children } = self.contentContainer;
    let first = true;
    for (const { kind, markdown } of self.markdownSlots) {
      const at = children.indexOf(markdown);
      if (kind !== "text" || at < 0) continue;
      if (!replies.has(markdown)) replies.set(markdown, new Reply(markdown, self.outputPad, first));
      children[at] = replies.get(markdown);
      first = false;
    }
  });

  // Pi prints ### in front of smaller headings. Colour and weight say it already.
  wrap(Markdown, "markdown.renderToken", (_self, original, [token, ...rest]) =>
    original(token.type === "heading" && token.depth > 2 ? { ...token, depth: 2 } : token, ...rest));

  const cut = new WeakMap<object, { source: string[]; lines: string[] }>();
  wrap(ToolExecutionComponent, "tool.render", (self, original, args) => {
    const source: string[] = original(...args);
    if (source[0] !== "" || !follows(self)) { cut.delete(self); return source; }
    if (cut.get(self)?.source !== source) cut.set(self, { source, lines: source.slice(1) });
    return cut.get(self)!.lines;
  });
  wrap(ToolExecutionComponent, "tool.handleMouse", (self, original, [event]) =>
    original(cut.has(self) ? { ...event, y: event.y + 1, height: event.height + 1 } : event));
}

/** A first line's subject, never cut short, what to call it, and where in that line it starts. */
export type Whole = { text: string; name: string; at: number };
/** Something drawn in the conversation, for whoever looks for its text under the marks and margins added here. */
export type Part = {
  draw: (width: number) => readonly string[];
  margin?: (row: string) => number; // cells before the text of a row; without it, whatever the rows have in common
  end?: () => number; // where the text ends on the first line, when something follows it
  whole?: () => Whole;
  framed?: boolean; // the first and the last row are air
  sign?: string; // what stands before the text on its first row that is not air
  folds?: boolean; // a row can end in a fold mark
  gutter?: RegExp; // a diff's line numbers
  markdown?: boolean;
};
export function parts(block: Component): Part[] {
  const { outputPad: pad = 1, contentContainer, children, rendererState, toolName } = block as any;
  const draw = (width: number) => block.render(width);
  if (block instanceof AssistantMessageComponent && contentContainer) return contentContainer.children.map((child: Component): Part => (
    { draw: width => child.render(width), margin: () => child instanceof Reply ? pad + 2 : pad, markdown: true,
      sign: child instanceof Reply && child.first ? " ".repeat(pad) + "π " : undefined }));
  const you = block instanceof UserMessageComponent && children[0];
  if (you instanceof You) return [{ draw, margin: () => pad + 2, framed: true, sign: " ".repeat(pad) + "› ", folds: you.folds, markdown: true }];
  const row = block instanceof ToolExecutionComponent && rendererState?.[ROW];
  if (row instanceof Row && !row.broken) return [{
    draw, end: () => row.edge, gutter: toolName === "edit" ? /^ *\d+ [+− ] / : undefined,
    margin: text => /^ *▎ /.exec(text)?.[0].length ?? (/^ *\S/.exec(text)?.[0].length === row.mark + 1 ? row.margin : /^ */.exec(text)![0].length),
    whole: () => ({
      text: row.subject, at: own[toolName] ? row.at : 0,
      name: shells.includes(toolName) ? "the command" : files.includes(toolName) ? "the path" : "the call",
    }),
  }];
  return [{ draw }];
}
/** Whether it has words of yours or Pi's, rather than what a tool or Pi's own notices say. */
export const speaks = (block: Component) => block instanceof UserMessageComponent
  || block instanceof AssistantMessageComponent && (block as any).markdownSlots?.some((slot: { kind: string }) => slot.kind === "text");

// The same signs, words and colours as the task's tab.
const moods: Record<string, [Color, string]> = {
  working: ["syntaxType", "◐ working"], waiting: ["warning", "? needs you"], error: ["error", "⊗ error"],
  done: ["toolTitle", "● done"], stopped: ["muted", "■ stopped"],
};
const short = (n: number) => n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : n >= 1000 ? Math.round(n / 1000) + "k" : String(n);
const METER = 14;
const POLE = `\x1b[38;2;${rgb.edge}m▍\x1b[39m`;

const BRANCH = "\uea68", FOLDER = "\uea83";
const briefly: Record<string, string> = { minimal: "min", medium: "med" };
/** What a row about the agent has room for, from everything to the least. */
type Fit = { name: "full" | "short"; engine: "provider" | "whole" | "cut" | "brief" | "name" | "none"; usage: "left" | "size" | "short" };
const FITS: Fit[] = [
  { name: "full", engine: "provider", usage: "left" }, { name: "full", engine: "whole", usage: "left" },
  { name: "short", engine: "whole", usage: "left" }, { name: "short", engine: "whole", usage: "size" },
  { name: "short", engine: "cut", usage: "size" }, { name: "short", engine: "brief", usage: "size" },
  { name: "short", engine: "name", usage: "size" }, { name: "short", engine: "name", usage: "short" },
  { name: "short", engine: "none", usage: "short" },
];

/** Who this pane is, on a fixed row of Pi's own layout above the transcript, so nothing is covered. It lines up
    with the file header in the Neovim beside it. Where the agent works, its model, effort and context use are
    on a row above the prompt. */
class Head {
  provider = "";
  model = "";
  effort = "";
  used?: ReturnType<ExtensionContext["getContextUsage"]>;
  pad = 1;
  /** Whether the keys go to this pane. */
  focused = true;
  /** Whether a row is on screen: not in a very short pane, nor in Pi's regular screen mode. */
  shown = false;
  /** Whether the prompt is there to draw the row above it. A dialog of Pi's own takes its place. */
  prompted = () => true;
  private tui?: TUI;
  private root?: VStack;
  private closed = false;
  private roomy = true;
  private readonly checkout: Checkout;
  private heard?: Set<unknown>;
  private began?: number;
  private ticks?: ReturnType<typeof setInterval>;

  constructor(public ctx: ExtensionContext, private mood: () => string, private news: () => string, private worked: () => Worked | undefined) {
    this.checkout = new Checkout(ctx.cwd, () => this.tui?.requestRender());
  }

  /** Read again where the agent works, before something depends on it. */
  refresh() {
    this.checkout.refresh();
    this.tui?.requestRender();
  }
  /** The whole name of the place, as plain text. */
  where() { return this.checkout.place.names[0].text; }

  update(pi: ExtensionAPI, ctx: ExtensionContext) {
    this.ctx = ctx;
    this.provider = clean(ctx.model?.provider ?? "").trim();
    this.model = ctx.model ? clean(ctx.model.id).trim() : "";
    this.effort = ctx.model?.reasoning ? pi.getThinkingLevel() : "";
    this.used = ctx.getContextUsage();
    this.tui?.requestRender();
  }

  /** A run is going on: its clocks move until it has settled. */
  work(on: boolean) {
    if (on === (this.began !== undefined)) return;
    this.began = on ? Date.now() : undefined;
    clearInterval(this.ticks);
    this.ticks = on ? setInterval(() => this.tui?.requestRender(), 120) : undefined;
    this.ticks?.unref();
    this.tui?.requestRender();
  }

  /** What the lead does right now, and since when, for the row above the prompt. */
  activity(width: number, active: number | undefined) {
    if (this.began === undefined) return;
    const t = theme();
    const calls = [...running.values()];
    const call = calls.at(-1);
    const total = elapsed(Date.now() - this.began);
    const more = calls.length > 1 ? " · " + (calls.length - 1) + " more" : "";
    const since = t.fg("muted", " · " + (call ? elapsed(Date.now() - call.at) + more : total));
    const facts = [active ? active + " active" : "", call ? total + " total" : ""].filter(Boolean);
    const said = call ? "Running " + call.about : "Working";
    let right = "", room = 0;
    do {
      right = facts.join("   ");
      room = width - 3 - visibleWidth(since) - (right ? visibleWidth(right) + 3 : 0);
    } while (room < Math.min(24, visibleWidth(said)) && facts.pop());
    const left = t.fg("syntaxType", spin(120)) + " " + t.fg("text", truncateToWidth(said, Math.max(1, room), "…")) + since;
    return truncateToWidth(left + " ".repeat(Math.max(1, width - 1 - visibleWidth(left) - visibleWidth(right))) + t.fg("muted", right), width, "");
  }

  /** The pole down the pane with your keys. It takes only cells that nothing has drawn on. */
  readonly frame = (screen: string[]) => !this.focused || !this.shown ? screen : screen.map(line => {
    if (image(line)) return line;
    const lead = /^(?:\x1b\[[0-9;:]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))*/.exec(line)![0];
    const rest = line.slice(lead.length);
    return rest && rest[0] !== " " || /\x1b\[(?:[0-9;:]*;)?(?:48[;:]|7m)/.test(lead) ? line : POLE + lead + rest.slice(1);
  });

  // An overlay would hide the first lines, stop text selection from scrolling and block switching the screen mode.
  mount(tui: TUI) {
    // Pi can draw the old header once more after its session has ended. Do not put its rows back.
    if (this.closed) return;
    this.tui = tui;
    this.listen();
    const root = isViewportTUI(tui) ? (tui as unknown as { layoutRoot?: unknown }).layoutRoot : undefined;
    if (!root) this.shown = false;
    if (!root || root === this.root) return;
    const parts = root instanceof VStack && (root as unknown as { entries?: { component: Component }[] }).entries;
    if (!parts || parts.length !== 2 || !(parts[0].component instanceof ScrollView)) return;
    const rest = [...parts];
    this.root = root as VStack;
    this.root.clear();
    this.root.addChild(this.title, { basis: 1, grow: 0, shrink: 0, visible: ({ height }) => {
      this.roomy = height >= 20;
      return this.shown = height >= 8;
    } });
    this.root.addChild(this.overflow, { basis: 1, grow: 0, shrink: 0,
      visible: ({ width, height }) => height >= 14 && !!this.tabs?.overflow(width) });
    const [page, dock] = rest.map(({ component, ...options }) => () => this.root!.addChild(component, options));
    page();
    this.root.addChild(this.above, { basis: 1, grow: 0, shrink: 0, visible: () => this.shown && !this.prompted() });
    dock();
    tui.requestRender();
  }

  close() {
    this.closed = true;
    this.checkout.close();
    clearInterval(this.ticks);
    this.began = this.ticks = undefined;
    this.heard?.delete(this.hear);
    this.heard = undefined;
    this.root?.removeChild(this.title);
    this.root?.removeChild(this.above);
    this.root?.removeChild(this.overflow);
    this.root = this.tui = undefined;
    this.shown = false;
  }

  private readonly hear = (data: string) => {
    if (data !== "\x1b[I" && data !== "\x1b[O") return;
    this.focused = data === "\x1b[I";
    if (this.focused) this.tabs?.focus();
    else this.tabs?.blur();
    this.refresh();
  };

  /** Pi's screen swallows the terminal's focus reports, so hear them before it does. Each screen mode has a
      listener list of its own behind the same tui, so this looks again on every frame. */
  private listen() {
    const { inputListeners: all } = this.tui as unknown as { inputListeners?: unknown };
    if (!(all instanceof Set) || all === this.heard) return;
    this.heard?.delete(this.hear);
    this.heard = all;
    const rest = [...all];
    all.clear();
    for (const listener of [this.hear, ...rest]) all.add(listener);
    // Nothing is reported until the focus changes, and never in the regular mode. You are typing here when you
    // change the mode, but a pane can start while the keys go to another.
    this.focused = true;
    const { TMUX, TMUX_PANE: pane } = process.env;
    if (!isViewportTUI(this.tui!) || !TMUX || !pane) return;
    try {
      this.focused = execFileSync("tmux", ["display-message", "-p", "-t", pane, "#{pane_active}"],
        { encoding: "utf8", timeout: 750, stdio: ["ignore", "pipe", "ignore"] }).trim() !== "0";
    } catch { /* no answer: assume it has them */ }
  }

  /** How full it is and of what size, and what is left once that is little. */
  private usage(how: Fit["usage"]) {
    const { used } = this;
    if (!used) return { text: "", meter: () => "" };
    const t = theme();
    const { percent, tokens, contextWindow: size } = used;
    const tone: Color = percent && percent > 95 ? "error" : percent && percent > 80 ? "warning" : "muted";
    const loud = tone !== "muted";
    const share = percent === null ? "?" : Math.round(percent) + "%";
    const left = loud && tokens !== null && how === "left" ? " · " + short(Math.max(0, size - tokens)) + " left" : "";
    return {
      text: t.fg(tone, (loud ? t.bold(share) : share) + (how === "short" ? "/" : " of ") + short(size) + left),
      meter: (room: number) => {
        const cells = Math.min(METER, room);
        if (percent === null || cells < 3) return "";
        const full = Math.min(cells, Math.round(percent / 100 * cells));
        return t.fg(tone, "━".repeat(full)) + t.fg(DIVIDER, "─".repeat(cells - full)) + "  ";
      },
    };
  }
  private engine(how: Fit["engine"], room: number) {
    const t = theme();
    if (how === "none") return "";
    if (!this.model) return t.fg("warning", "no model");
    const before = how === "provider" && this.provider ? this.provider + "  " : "";
    const after = !this.effort || how === "name" ? "" : how === "brief" ? " · " + (briefly[this.effort] ?? this.effort) : "  ·  " + this.effort;
    // Of a name that gives way, enough stays to tell it from another.
    const whole = how === "provider" || how === "whole";
    const name = truncateToWidth(this.model, whole ? Infinity : Math.max(6, room - visibleWidth(before + after)), "…");
    return t.fg(SUBTLE, before) + t.fg("muted", name + after);
  }

  /** Where it works, with what, and how full it is. The meter goes first, then what is left and the provider,
      the start of a branch, the end of the model's name, and the start of the folder last. */
  private facts(room: number, fits: Fit[], meter = false, spread = true, own = "") {
    const t = theme();
    const { known, names } = this.checkout.place;
    const row = ({ text, folder }: Name, engine: string, usage: string) => {
      const mark = (folder ? FOLDER : BRANCH) + "  ", tone = known ? "mdLink" : "warning";
      const left = (own ? t.fg(tone, mark) + t.fg("muted", own) + t.fg(tone, text) : t.fg(tone, mark + text)) + (engine ? "  " + engine : "");
      return { left, right: usage, free: room - visibleWidth(left) - (usage ? visibleWidth(usage) + 2 : 0) };
    };
    const join = ({ left, right, free }: ReturnType<typeof row>) => left + (right ? " ".repeat(2 + (spread ? Math.max(0, free) : 0)) + right : "");
    // A branch without its middle still names it.
    const brief = names[1]?.folder === false ? names.slice(1) : names;
    for (const { name, engine, usage } of fits) {
      const { text, meter: draw } = this.usage(usage);
      for (const place of name === "full" ? names.slice(0, 1) : brief) {
        const said = this.engine(engine, row(place, "", text).free - 2);
        const drawn = row(place, said, text);
        if (drawn.free >= 0) return join(row(place, said, (meter ? draw(drawn.free - 2) : "") + text));
      }
    }
    const least = this.usage("short").text;
    const last = names.at(-1)!;
    const space = room - 3 - own.length - (least ? visibleWidth(least) + 2 : 0);
    // Less than this says nothing about the place.
    return space < 4 ? t.fg(known ? "mdLink" : "warning", tail(last.text, room)) : join(row({ ...last, text: tail(last.text, space) }, "", least));
  }

  private spoken({ icon: name, pieces }: Said) {
    const t = theme();
    const mark = name === "gone" ? t.fg("warning", "\uea6c") : name === "unknown" ? t.fg("warning", "?") : t.fg("mdLink", icon(name));
    return mark + "  " + pieces.map(({ text, look }) => look === "place" ? t.bold(t.fg("mdLink", text)) : look === "other" ? t.fg("mdLink", text)
      : look === "ask" ? t.bold(t.fg("warning", text)) : t.fg(look === "quiet" ? "muted" : "text", text)).join("");
  }
  /** Where it worked, if that is not here. The start of the latest name is the last thing to go. */
  private elsewhere(room: number, said = [...this.worked()?.said() ?? [], ...this.worked()?.brief() ?? []]) {
    // In a very narrow pane the count goes too, before the name is cut.
    const whole = said.find(one => 3 + visibleWidth(one.pieces.map(p => p.text).join("")) <= room);
    const least = said.at(-1);
    if (whole || !least) return whole && this.spoken(whole);
    const at = least.pieces.findIndex(p => p.look === "place" || p.look === "ask");
    const rest = visibleWidth(least.pieces.filter((_, i) => i !== at).map(p => p.text).join(""));
    if (at < 0 || room - 3 - rest < 6) return truncateToWidth(this.spoken(least), room, "…");
    return this.spoken({ ...least, pieces: least.pieces.map((p, i) => i === at ? { ...p, text: tail(p.text, room - 3 - rest) } : p) });
  }
  /** Both facts in one row, for a pane without space for two. */
  private both(room: number) {
    const worked = this.worked(), said = worked?.said() ?? [];
    if (!worked || !said.length) return;
    const t = theme();
    const usage = this.usage("short").text, right = usage ? visibleWidth(usage) + 2 : 0;
    const { names, known } = this.checkout.place;
    const join = (left: string) => left + " ".repeat(Math.max(2, room - visibleWidth(left) - visibleWidth(usage))) + usage;
    for (const one of said.slice(0, 2)) {
      const left = this.spoken(one) + t.fg("muted", " · Pi in ") + t.fg(known ? "mdLink" : "warning", names[0].text);
      const free = room - visibleWidth(left) - right;
      if (free >= 0) {
        const engine = this.engine("cut", free - 2);
        return join(left + (free - 2 >= visibleWidth(engine) && engine ? "  " + engine : ""));
      }
    }
    const here = said[0].pieces[0].text.startsWith("edited here");
    const brief = worked.brief().map(one => here ? one : { ...one, pieces: [...one.pieces.filter(p => p.text !== ", edited here"), { text: ", not here" }] });
    const fits = brief.some(({ pieces }) => 3 + right + visibleWidth(pieces.map(p => p.text).join("")) <= room);
    return fits ? join(this.elsewhere(room - right, brief) ?? "") : this.elsewhere(room, brief);
  }

  /** The rows above the prompt, or none when there is no space here: then the bottom row has them, in brief. */
  info(width: number): string[] {
    if (!this.shown || !this.prompted()) return [];
    const elsewhere = this.roomy && this.elsewhere(this.room(width));
    return elsewhere ? [truncateToWidth(" " + elsewhere, width, ""), this.line(width, "Pi in ")] : [this.line(width)];
  }
  private room(width: number) { return Math.max(1, width - 1 - (width < 60 ? 0 : 1)); }
  private line(width: number, own = "") {
    const room = this.room(width);
    const both = !own && this.both(room);
    if (both) return truncateToWidth(" " + both, width, "");
    return truncateToWidth(" " + this.facts(room, this.roomy ? FITS : FITS.filter(fit => fit.engine !== "provider")
      .map(fit => fit.usage === "left" ? { ...fit, usage: "size" } : fit), this.roomy, true, own), width, "");
  }
  private readonly above: Component = {
    invalidate() {},
    render: width => [width < 44 ? this.line(width) : " " + this.line(width - 2)],
  };

  /** The same facts for one short row. */
  brief(room: number) { return room < 1 ? "" : this.both(room) ?? this.facts(room, FITS.filter(fit => fit.name === "short" && fit.usage !== "left"), false, false); }

  tabs?: { title(width: number, focused: boolean): string | undefined; overflow(width: number): string | undefined; click(x: number): void; blur(): void; focus(): void };
  private readonly overflow: Component = {
    invalidate() {},
    render: width => [this.tabs?.overflow(width) ?? ""],
  };
  private readonly title: Component = {
    invalidate() {},
    handleMouse: event => {
      if (event.type === "click" && event.button === "left" && this.tabs) {
        this.tabs.click(event.x);
        return { handled: true };
      }
    },
    render: width => {
      const tabs = this.tabs?.title(width, this.focused);
      if (tabs) return [tabs];
      const t = theme();
      const { lead } = route(this.ctx);
      const [colour, word] = moods[this.mood()] ?? [];
      // The end of a long name gives way before the state.
      const kept = word ? visibleWidth(word) + 2 : 0;
      const name = truncateToWidth(lead, Math.max(Math.min(8, width - 4), width - 4 - kept), "…");
      const left = (this.focused ? fill("mauve", t.bold(ink("crust", " π " + name + " ")), visibleWidth(name) + 4)
        : t.bold(" " + t.fg("toolTitle", "π") + " " + t.fg("text", name)) + " ") + (colour ? "  " + t.fg(colour, word) : "");
      const said = this.news();
      const news = said ? "   " + t.fg("text", said) : "";
      const shown = left + (visibleWidth(left) + visibleWidth(news) <= width - 2 ? news : "");
      const line = truncateToWidth(shown, width, "", true);
      // Underlined from edge to edge. A terminal without coloured underlines draws the cells between words in their own ink.
      const on = `\x1b[4m\x1b[58:2::${rgb.edge.replaceAll(";", ":")}m`, blank = `\x1b[38;2;${rgb.edge}m`;
      return [this.focused ? on + blank + line.replace(/\x1b\[0?m/g, reset => reset + on + blank).replaceAll("\x1b[39m", blank) + "\x1b[24m\x1b[59m\x1b[39m" : line];
    },
  };
}

/** In place of Pi's logo and key list: a hint while there is no conversation, then nothing. */
class Opening implements Component {
  constructor(private tui: TUI, private head: Head, private empty: () => boolean) {}
  invalidate() {}
  /** Again on every frame: Pi swaps its screen when the user changes the screen mode. */
  settle() {
    try { this.head.mount(this.tui); } catch { /* another layout: the bottom row keeps the model */ }
    // Pi draws this one before the header, so it has to go before that.
    const top = (this.tui.children[0] as Container | undefined)?.children?.[0];
    const above = top instanceof Container && top.children[0];
    if (above instanceof Spacer) above.setLines(0);
  }
  render(width: number) {
    this.settle();
    // Pi's containers are found from here: this header sits in the first one, the conversation in the last.
    const page = this.tui.children[0] as Container | undefined;
    const [top, , chat] = page?.children ?? [];
    if (chat instanceof Container) host.chat = chat;
    // One blank row under the title is enough. Your own message brings its air along, and a notice its blank row.
    const first = chat instanceof Container && chat.children[0];
    const air = first instanceof UserMessageComponent || first instanceof Spacer ? 0 : 1;
    const around = top instanceof Container ? top.children : [];
    const at = around.indexOf(this);
    const below = at < 0 ? undefined : around[at + 1];
    const spaced = below instanceof Spacer;
    if (spaced) below.setLines(this.empty() ? 1 : air);
    if (!this.empty()) return spaced || !air ? [] : [""];
    const t = theme();
    const { pad } = this.head;
    return ["", t.fg("text", "Ask about the code."), ...(process.env.SOURCE_FIRST_PAIR
      ? [t.fg("muted", "In Neovim, ") + t.fg("text", "Space pa") + t.fg("muted", " attaches the current line.")] : [])]
      .flatMap(line => line ? wrapTextWithAnsi(line, Math.max(1, width - pad * 2 - 3)) : [""])
      .map(line => " ".repeat(pad + 2) + line);
  }
}

/** Returns the pane's head, once a session has one. mood names what the lead is doing, news what it leaves to look at. */
export function look(pi: ExtensionAPI, mood: () => string, news: () => string, worked: () => Worked | undefined) {
  tools(pi);
  messages();
  let head: Head | undefined;
  let empty = true;
  // A question stays Pi's own dialog. Only its drawing changes, and only while it waits for you.
  wrap(ExtensionSelectorComponent, "question.render", (self, original, [width]) =>
    mood() === "waiting" && head ? question(self, width, head.ctx) ?? original(width) : original(width));
  wrap(TuiAltScreen, "frame.compositeFlashes", (_self, original, [screen, ...rest]) => original(host.frame?.(screen) ?? screen, ...rest));
  const spoken = (ctx: ExtensionContext) => ctx.sessionManager.getBranch()
    .some(e => ["message", "custom_message", "compaction", "branch_summary"].includes(e.type));

  pi.on("session_start", (_event, ctx) => {
    head?.close();
    if (ctx.mode !== "tui") return;
    const current = head = new Head(ctx, mood, news, worked);
    current.pad = pi.getSettings().outputPad ?? 1;
    empty = !spoken(ctx);
    host.expanded = () => ctx.ui.getToolsExpanded();
    host.lit = () => current.focused;
    host.place = finder(ctx.cwd);
    host.frame = current.frame;
    // Hidden thinking leaves no empty label between calls; the thinking key still shows it.
    ctx.ui.setHiddenThinkingLabel("");
    ctx.ui.setHeader(tui => {
      const opening = new Opening(tui, current, () => empty);
      opening.settle();
      return opening;
    });
    current.update(pi, ctx);
  });
  pi.on("session_shutdown", () => {
    head?.close();
    head = undefined;
    host.lit = host.place = host.frame = undefined;
  });
  pi.on("agent_start", () => head?.work(true));
  pi.on("agent_settled", () => head?.work(false));
  pi.on("message_start", () => { empty = false; });
  pi.on("user_bash", () => { empty = false; });
  pi.on("session_tree", (_event, ctx) => { empty = !spoken(ctx); });
  for (const event of ["model_select", "thinking_level_select", "turn_end", "agent_settled", "session_compact", "session_tree"]) {
    pi.on(event as "turn_end", (_event, ctx) => { head?.update(pi, ctx); });
  }
  return () => head;
}
