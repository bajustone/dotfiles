/** How the conversation looks. Display only: never changes messages, tools or settings. */
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import {
  AssistantMessageComponent, type ExtensionAPI, type ExtensionContext, formatReadLineRange, keyText, renderDiff,
  type Theme, ToolExecutionComponent, type ToolRenderers, UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
  type Component, Container, isViewportTUI, Markdown, ScrollView, sliceByColumn, Spacer, stripTerminalSequences,
  type TUI, type TuiMouseEvent, truncateToWidth, visibleWidth, VStack, wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { type Color, fill, route, sides } from "./modal.ts";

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
/** Pi's coloured diff; wrapped code stays right of the line numbers. */
function patch(diff: string, width: number) {
  return renderDiff(clean(diff)).split("\n").flatMap(line => {
    const gutter = /^[+\- ] *\d+ /.exec(stripTerminalSequences(line))?.[0].length ?? 0;
    const size = visibleWidth(line);
    if (!gutter || size <= width || width - gutter < 8) return wrapTextWithAnsi(line, width);
    return wrapTextWithAnsi(sliceByColumn(line, gutter, size - gutter), width - gutter)
      .map((part, i) => (i ? " ".repeat(gutter) : sliceByColumn(line, 0, gutter) + "\x1b[39m") + part);
  });
}
/** The end of a path says more than its start. */
function tail(path: string, width: number) {
  const size = visibleWidth(path);
  return size <= width ? path : width < 2 ? "…" : "…" + sliceByColumn(path, size - width + 1, width - 1, true);
}
const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

/** One raised or sunken row: a coloured bar, the text, and the background up to the edge. */
function strip(bar: string, text: string, width: number, pad: number, bg: string) {
  if (image(text)) return safe(text);
  const room = Math.max(1, width - pad * 2 - 3);
  let line = safe(text);
  if (visibleWidth(line) > room) line = truncateToWidth(line, room, "…");
  // A reset inside the text would also end the background.
  return " ".repeat(pad) + bg + bar + " " + line.replace(/\x1b\[(?:0|49)?m/g, reset => reset + bg)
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
const running = new Map<string, number>();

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
  private key(width: number) { return [this.version, width, this.live].join(); }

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
      facts.push(fg("success", "+" + count(string(this.args.content).replace(/\n$/, "").split("\n").length, "line")));
    }
    if (this.done && shells.includes(this.name)) {
      const code = this.context.isError && /Command exited with code (\d+)\s*$/.exec(this.text());
      if (code) facts.push(fg("error", "exit " + code[1]));
    }
    const { truncation } = (this.result?.details ?? {}) as { truncation?: { truncated?: boolean } };
    if (this.done && truncation?.truncated) facts.push(fg("warning", "cut short"));
    const started = running.get(this.context.toolCallId);
    // Only shells redraw every second; a frozen clock on other tools would mislead.
    const ms = this.done ? this.context.durationMs : started && shells.includes(this.name) ? Date.now() - started : undefined;
    if (ms !== undefined && ms >= 1000) {
      const s = Math.floor(ms / 1000);
      facts.push(fg("muted", s < 60 ? (this.done ? (ms / 1000).toFixed(1) : s) + "s" : Math.floor(s / 60) + "m " + s % 60 + "s"));
    }
    return facts;
  }

  /** While collapsed: why it failed, or what it is doing. Says how much more there is. */
  private excerpt(width: number, pad: number) {
    if (!this.result || this.done && !this.context.isError || this.boxedLive()) return [];
    const lines = this.text().split("\n").map(l => l.trim()).filter(Boolean);
    const said = lines.filter(l => !/^Command exited with code \d+$/.test(l));
    const failed = this.done;
    const line = failed ? said.find(l => /error|fail|fatal|exception|not found|denied|cannot|could not|panic|timed out/i.test(l)) ?? said[0]
      : said.at(-1);
    if (!line) return [];
    const rest = said.length - 1;
    const room = Math.max(1, width - pad * 2 - 2);
    const note = rest > 0 ? " · " + count(rest, "more line") : "";
    const rows = failed ? wrapTextWithAnsi(line, room) : [truncateToWidth(line, Math.max(8, room - visibleWidth(note)), "…")];
    const cut = rows.length > 2;
    const shown = rows.slice(0, 2).map(r => this.theme.fg(failed ? "error" : "muted", r));
    if (cut) shown[1] = truncateToWidth(shown[1], room - 1, "") + this.theme.fg("error", "…");
    if (note && visibleWidth(shown.at(-1)!) + visibleWidth(note) <= room) shown[shown.length - 1] += this.theme.fg("muted", note);
    else if (note) shown.push(this.theme.fg("muted", note.slice(3)));
    return shown.map(r => " ".repeat(pad + 2) + r);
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

  private box(lines: string[], width: number) {
    const { theme, context: { outputPad: pad } } = this;
    const bar = theme.fg("scrollbarTrack", "▎");
    return lines.map(l => strip(bar, l, width, pad, theme.getBgAnsi("toolPendingBg")));
  }

  render(width: number) {
    const key = this.key(width);
    if (this.drawn?.key === key) return this.drawn.lines;
    const { theme, context } = this;
    const { outputPad: pad, expanded } = context;
    const fg = theme.fg.bind(theme);
    const { name, about } = this.title();
    const mark = this.done ? context.isError ? fg("error", "✗") : fg("success", "✓") : this.live ? fg("syntaxType", "●") : fg("muted", "·");
    const inner = Math.max(8, width - pad * 2);
    const title = truncateToWidth(name, Math.max(4, Math.floor(inner / 2)), "…");
    const facts = this.facts();
    const paper = context.executionStarted && !this.result && !this.live; // an HTML export, where nothing unfolds this line
    let right = "", room = 0;
    do {
      right = [...facts, ...(paper ? [] : [fg("muted", expanded ? "–" : "+")])].join("  ");
      room = inner - 2 - visibleWidth(title) - 1 - visibleWidth(right) - 2;
    } while (room < Math.min(16, visibleWidth(about)) && facts.pop()); // the subject before the facts
    room = Math.max(0, room);
    const cut = visibleWidth(about) > room;
    const subject = files.includes(this.name) ? tail(about, room) : truncateToWidth(about, room, "…");
    const left = mark + " " + fg("toolTitle", title) + " " + fg("text", subject);
    this.edge = pad + Math.min(inner, visibleWidth(left));
    const lines = [" ".repeat(pad) + truncateToWidth(left + " ".repeat(Math.max(1, inner - visibleWidth(left) - visibleWidth(right))) + right, inner, "")];
    if (expanded) {
      let call: string[] = [];
      try { call = this.callLines(Math.max(1, inner - 3), cut); } catch { /* the first line still names the call */ }
      if (call.length && this.result) call.push("");
      for (const line of this.box(call, width)) lines.push(line);
    } else for (const line of this.excerpt(width, pad)) lines.push(line);
    this.drawn = { key, lines };
    return lines;
  }

  /** The result half, sunken under the first line. */
  readonly output: Component = {
    render: width => {
      if (!this.context.expanded && !this.boxedLive()) return nothing;
      const key = this.key(width);
      if (this.boxed?.key !== key) {
        const inner = Math.max(1, width - this.context.outputPad * 2 - 3);
        this.boxed = { key, lines: this.box(this.resultLines(inner), width) };
      }
      return this.boxed.lines;
    },
    invalidate: () => { this.version++; this.body?.invalidate?.(); },
    // An extension's own controls keep working inside the frame; other clicks fold the row, as everywhere.
    handleMouse: event => {
      const left = this.context.outputPad + 2;
      return this.body?.handleMouse?.({ ...event, x: event.x - left, y: event.y + this.above, width: Math.max(1, event.width - left - this.context.outputPad - 1) });
    },
  };
}

const ROW = Symbol.for("source-first.row");
function tools(pi: ExtensionAPI) {
  pi.on("tool_execution_start", e => { running.set(e.toolCallId, Date.now()); });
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
};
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
    const head = /^(Reference|Snapshot|Patch): ([^\n]+)(?:\n|$)/.exec(rest);
    if (!head) return;
    rest = rest.slice(head[0].length);
    const item: Attachment = { kind: { Reference: "path", Snapshot: "code", Patch: "patch" }[head[1]]!, label: head[2] };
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
  /** Cells before the text, and where it ends on a first line with a fold mark. */
  margin = 0;
  edge = 0;
  private drawn?: { width: number; lines: string[] };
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
    if (this.drawn?.width !== width) {
      let lines: string[];
      try { lines = this.draw(width); } catch { lines = [...this.whole().render(width)]; }
      this.drawn = { width, lines };
    }
    return this.drawn.lines;
  }

  private draw(width: number) {
    const t = theme();
    const fg = t.fg.bind(t);
    const room = Math.max(1, width - this.pad * 2 - 3 - (this.parts ? 2 : 0));
    const label = "YOU   ";
    const body = (w: number) => {
      const lines = trim((this.parts && this.open ? this.whole() : this.said).render(Math.max(1, w)));
      if (this.parts && !this.open) for (const { kind, label, lines: n } of this.parts.items) {
        const [, file, state] = /^(.*?)( \(.*\))?$/.exec(clean(label))!;
        const space = w - kind.length - 1 - visibleWidth(state ?? "");
        const size = n ? " · " + count(n, "line") : "";
        const fits = space - size.length >= Math.min(12, visibleWidth(file));
        lines.push(fg("muted", kind + " ") + fg("border", tail(file, fits ? space - size.length : space)) + fg("muted", (state ?? "") + (fits ? size : "")));
      }
      return lines;
    };
    // Beside the label while that leaves a readable column, else below it.
    let lines = body(room - label.length);
    const beside = room >= 56 || lines.length <= 3;
    this.margin = this.pad + 2 + (beside ? label.length : 0);
    if (beside) lines = lines.map((line, i) => (i ? " ".repeat(label.length) : t.bold(fg("border", "YOU")) + "   ") + line);
    else lines = [t.bold(fg("border", "YOU")), ...body(room)];
    this.edge = this.parts ? this.pad + 2 + visibleWidth(lines[0]) : 0;
    if (this.parts) lines[0] += " ".repeat(Math.max(1, room + 1 - visibleWidth(lines[0]))) + fg("muted", this.open ? "–" : "+");
    const bar = fg("border", "▎"), bg = t.getBgAnsi("userMessageBg");
    return ["", ...lines, ""].map(line => strip(bar, line, width, this.pad, bg));
  }
}

/** The text of one reply, hung from a π so it lines up with the tool names. */
class Reply implements Component {
  private drawn?: { source: readonly string[]; mark: string; lines: string[] };
  constructor(private text: Component, private pad: number, private first: boolean) {}
  invalidate() {
    this.text.invalidate?.();
    this.drawn = undefined;
  }
  render(width: number) {
    const source = this.text.render(Math.max(1, width - 2));
    const mark = this.first ? theme().bold(theme().fg("mdHeading", "π")) + " " : "  ";
    if (this.drawn?.source === source && this.drawn.mark === mark) return this.drawn.lines;
    const margin = " ".repeat(this.pad);
    const lines = source.map((line, i) => image(line) ? safe(line)
      : margin + (i ? "  " : mark) + safe(line.startsWith(margin) ? line.slice(this.pad) : line));
    this.drawn = { source, mark, lines };
    return lines;
  }
}

const PLACE = Symbol("place");
/** Whether the row above this call is another call, so the two can touch. */
function follows(self: any) {
  const list: any[] | undefined = host.chat?.children;
  if (!list) return false;
  if (list[self[PLACE]] !== self) list.forEach((child, i) => { child[PLACE] = i; });
  if (list[self[PLACE]] !== self) return false;
  for (let i = self[PLACE] - 1; i >= 0; i--) {
    const above = list[i];
    if (above instanceof ToolExecutionComponent) {
      const { hideComponent, imageComponents } = above as any;
      if (!hideComponent) return imageComponents?.length === 0;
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
    const you = new You(self.text, self.outputPad, text => new Markdown(text, 0, 0, self.markdownTheme, defaultTextStyle, options));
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
  margin?: () => number; // cells before the text of every row; without it, whatever the rows have in common
  end?: () => number; // where the text ends on the first line, when something follows it
  whole?: () => Whole;
  label?: string; // a first line that is no text at all
  gutter?: RegExp; // a diff's line numbers
  markdown?: boolean;
};
export function parts(block: Component): Part[] {
  const { outputPad: pad = 1, contentContainer, children, rendererState, toolName } = block as any;
  const draw = (width: number) => block.render(width);
  if (block instanceof AssistantMessageComponent && contentContainer) return contentContainer.children.map((child: Component): Part => (
    { draw: width => child.render(width), margin: () => child instanceof Reply ? pad + 2 : pad, markdown: true }));
  const you = block instanceof UserMessageComponent && children[0];
  if (you instanceof You) return [{ draw, margin: () => you.margin, end: () => you.edge, label: "YOU", markdown: true }];
  const row = block instanceof ToolExecutionComponent && rendererState?.[ROW];
  if (row instanceof Row && !row.broken) return [{
    draw, margin: () => pad + 2, end: () => row.edge, gutter: toolName === "edit" ? /^[+\- ] *\d+ / : undefined,
    whole: () => ({
      text: row.subject, at: own[toolName] ? toolName.length + 1 : 0,
      name: shells.includes(toolName) ? "the command" : files.includes(toolName) ? "the path" : "the call",
    }),
  }];
  return [{ draw }];
}
/** Whether it has words of yours or Pi's, rather than what a tool or Pi's own notices say. */
export const speaks = (block: Component) => block instanceof UserMessageComponent
  || block instanceof AssistantMessageComponent && (block as any).markdownSlots?.some((slot: { kind: string }) => slot.kind === "text");

// The same words and colours as the task's tab.
const moods: Record<string, [Color, string]> = {
  working: ["syntaxType", "working"], waiting: ["warning", "needs you"], error: ["error", "error"],
  done: ["toolTitle", "done"], stopped: ["muted", "stopped"],
};

/** Who this pane is, then its model, effort and context use, on fixed rows of Pi's own layout above the
    transcript, so nothing is covered. The first row lines up with the file header in the Neovim beside it. */
class Head {
  model = "";
  effort = "";
  used?: number | null;
  pad = 1;
  /** Whether the keys go to this pane. */
  focused = true;
  /** Whether a row is on screen: not in a very short pane, nor in Pi's regular screen mode. */
  shown = false;
  private tui?: TUI;
  private root?: VStack;
  private roomy = true;
  private heard?: Set<unknown>;

  constructor(private ctx: ExtensionContext, private mood: () => string, private news: () => string) {}

  update(pi: ExtensionAPI, ctx: ExtensionContext) {
    this.ctx = ctx;
    this.model = ctx.model ? clean(ctx.model.id).trim() : "";
    this.effort = ctx.model?.reasoning ? pi.getThinkingLevel() : "";
    this.used = ctx.getContextUsage()?.percent;
    this.tui?.requestRender();
  }

  // An overlay would hide the first lines, stop text selection from scrolling and block switching the screen mode.
  mount(tui: TUI) {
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
    this.root.addChild(this.title, { basis: 1, grow: 0, shrink: 0, visible: ({ height }) => this.shown = height >= 8 });
    this.root.addChild(this.engine, { basis: 2, grow: 0, shrink: 0, visible: ({ height }) => this.roomy = height >= 20 });
    for (const { component, ...options } of rest) this.root.addChild(component, options);
    tui.requestRender();
  }

  close() {
    this.heard?.delete(this.hear);
    this.heard = undefined;
    this.root?.removeChild(this.title);
    this.root?.removeChild(this.engine);
    this.root = this.tui = undefined;
    this.shown = false;
  }

  private readonly hear = (data: string) => {
    if (data !== "\x1b[I" && data !== "\x1b[O") return;
    this.focused = data === "\x1b[I";
    this.tui?.requestRender();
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

  private usage(prefix = "") {
    const { used } = this;
    if (used === undefined) return "";
    const colour = used && used > 95 ? "error" : used && used > 80 ? "warning" : "muted";
    return theme().fg("muted", prefix) + theme().fg(colour, (used === null ? "?" : Math.round(used) + "%") + (prefix ? "" : " ctx"));
  }

  /** The same facts for one short row. */
  brief(room: number) {
    const t = theme();
    const model = this.model ? t.fg("border", this.model) : t.fg("warning", "no model");
    const effort = this.effort ? t.fg("muted", " · ") + t.fg("syntaxType", this.effort) : "";
    return [model + effort + this.usage(" · "), model + this.usage(" · "), this.usage()].find(text => visibleWidth(text) <= room) ?? "";
  }

  private readonly title: Component = {
    invalidate() {},
    render: width => {
      const t = theme();
      const [colour, word] = moods[this.mood()] ?? [];
      const left = (this.focused ? t.fg("accent", "▎") : " ") + t.fg("accent", t.bold("π " + route(this.ctx).lead)) + (colour ? "  " + t.fg(colour, word) : "");
      const room = width - visibleWidth(left) - 3;
      const news = this.news();
      const right = this.roomy ? news.length <= room ? t.fg("text", news) : "" : this.brief(room);
      return [fill(this.focused ? "head" : "mantle", sides(left, right + " ", width), width)];
    },
  };

  private readonly engine: Component = {
    invalidate() {},
    render: width => {
      const t = theme();
      const inner = Math.max(1, width - this.pad * 2);
      const right = this.usage();
      const room = inner - (right ? visibleWidth(right) + 2 : 0);
      const effort = this.effort && visibleWidth(this.model) + 2 + 3 + this.effort.length + 2 <= room ? this.effort + " ▾" : "";
      const left = (this.model ? t.fg("border", truncateToWidth(this.model, Math.max(1, room - 2), "…") + " ▾") : t.fg("warning", "no model"))
        + (effort && "   " + t.fg("syntaxType", effort));
      const gap = " ".repeat(Math.max(1, inner - visibleWidth(left) - visibleWidth(right)));
      return [" ".repeat(this.pad) + truncateToWidth(left + gap + right, inner, ""), t.fg("scrollbarTrack", "─".repeat(width))];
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
  }
  render(width: number) {
    this.settle();
    // Pi's containers are found from here: this header sits in the first one, the conversation in the last.
    const page = this.tui.children[0] as Container | undefined;
    const [top, , chat] = page?.children ?? [];
    if (chat instanceof Container) host.chat = chat;
    const spacer = top instanceof Container && top.children.includes(this) && top.children[0];
    if (spacer instanceof Spacer) spacer.setLines(0); // one blank row under the divider is enough
    if (!this.empty()) return spacer ? [] : [""];
    const t = theme();
    const { pad } = this.head;
    const key = (id: "app.tools.expand" | "app.thinking.toggle", what: string) => {
      const [first] = keyText(id).split("/");
      return first && first.replace(/\b[a-z]/g, c => c.toUpperCase()).replaceAll("+", "-") + " " + what;
    };
    return ["", "Ask about the code." + (process.env.SOURCE_FIRST_PAIR ? " In Neovim, Space pa attaches the current line." : ""),
      [key("app.tools.expand", "tool output"), key("app.thinking.toggle", "thinking")].filter(Boolean).join(" · ")]
      .flatMap(line => line ? wrapTextWithAnsi(t.fg("muted", line), Math.max(1, width - pad * 2)) : [""])
      .map(line => " ".repeat(pad) + line);
  }
}

/** Returns the pane's head, once a session has one. mood names what the lead is doing, news what it leaves to look at. */
export function look(pi: ExtensionAPI, mood: () => string, news: () => string) {
  tools(pi);
  messages();
  let head: Head | undefined;
  let empty = true;
  const spoken = (ctx: ExtensionContext) => ctx.sessionManager.getBranch()
    .some(e => ["message", "custom_message", "compaction", "branch_summary"].includes(e.type));

  pi.on("session_start", (_event, ctx) => {
    head?.close();
    if (ctx.mode !== "tui") return;
    const current = head = new Head(ctx, mood, news);
    current.pad = pi.getSettings().outputPad ?? 1;
    empty = !spoken(ctx);
    host.expanded = () => ctx.ui.getToolsExpanded();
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
  });
  pi.on("message_start", () => { empty = false; });
  pi.on("user_bash", () => { empty = false; });
  pi.on("session_tree", (_event, ctx) => { empty = !spoken(ctx); });
  for (const event of ["model_select", "thinking_level_select", "turn_end", "agent_settled", "session_compact", "session_tree"]) {
    pi.on(event as "turn_end", (_event, ctx) => { head?.update(pi, ctx); });
  }
  return () => head;
}
