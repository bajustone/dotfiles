/** This lead only: its model and effort, chosen from the paired Neovim, and what its tools did. */
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { binding, clean, cleanLines, type Color, route, type Row, type View } from "./modal.ts";

export type Choice = { provider?: unknown; id?: unknown; level?: unknown };
type Model = NonNullable<ExtensionContext["model"]>;
const name = (m: Model) => m.provider + "/" + m.id;

export class Engine {
  constructor(private pi: ExtensionAPI, private ctx: ExtensionContext) {}

  // Pi's own list: only models with working credentials, scoped ones first.
  choices() {
    const current = this.ctx.model;
    const scoped = this.ctx.scopedModels.map(s => s.model);
    const seen = new Set<string>();
    const models = [...(current ? [current] : []), ...scoped, ...this.ctx.modelRegistry.getAvailable()]
      .filter(m => !seen.has(name(m)) && seen.add(name(m)))
      .slice(0, 500)
      .map(m => ({ provider: m.provider, id: m.id, levels: getSupportedThinkingLevels(m) }));
    return { current: current && { provider: current.provider, id: current.id }, level: this.pi.getThinkingLevel(), models };
  }

  // Session settings only. Pi's saved defaults and other leads are untouched.
  async apply(kind: "model" | "effort", choice: Choice) {
    const wanted = choice.provider + "/" + choice.id;
    if (kind === "effort") {
      const model = this.ctx.model;
      // Levels belong to a model. It may have changed while the list was open.
      if (!model || name(model) !== wanted) return { ok: false, message: "Model changed meanwhile; choose again" };
      const level = getSupportedThinkingLevels(model).find(l => l === choice.level);
      if (!level) return { ok: false, message: "This model has no such effort level" };
      this.pi.setThinkingLevel(level);
    } else {
      const model = this.ctx.modelRegistry.getAvailable().find(m => name(m) === wanted);
      if (!model || !await this.pi.setModel(model)) return { ok: false, message: "Model unavailable; check /login in Pi" };
    }
    const now = this.ctx.model;
    // During a run, Pi uses the new setting from its next request.
    return { ok: true, message: (now ? now.id : "no model") + " · " + this.pi.getThinkingLevel()
      + (this.ctx.isIdle() ? "" : " from the next step") };
  }
}

/** Pick an effort without submitting a command or replacing the draft. */
export class Effort {
  private choice?: { provider: string; id: string };
  private levels: ReturnType<typeof getSupportedThinkingLevels> = [];
  private selected = 0;

  constructor(private engine: Engine, private ctx: ExtensionContext, private redraw: () => void) {}

  get open() { return !!this.choice; }

  show() {
    const model = this.ctx.model;
    if (!model) return this.ctx.ui.notify("Choose a model with Space m first.", "info");
    const levels = getSupportedThinkingLevels(model);
    if (levels.length < 2) return this.ctx.ui.notify("This model has no reasoning levels to choose from.", "info");
    this.choice = { provider: model.provider, id: model.id };
    this.levels = levels;
    this.selected = Math.max(0, levels.findIndex(level => level === this.ctx.thinkingLevel));
  }

  hide() { this.choice = undefined; }

  private pick(index: number) {
    if (!this.choice || !this.levels[index]) return;
    const choice = { ...this.choice, level: this.levels[index] };
    this.hide();
    this.redraw();
    void this.engine.apply("effort", choice).then(result => this.ctx.ui.notify(result.message, result.ok ? "info" : "warning"),
      () => this.ctx.ui.notify("Could not change reasoning effort.", "warning"));
  }

  input(data: string) {
    if (!this.open) return false;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "q") this.hide();
    else if (matchesKey(data, "enter")) this.pick(this.selected);
    else if (data === "j" || matchesKey(data, "down")) this.selected = Math.min(this.levels.length - 1, this.selected + 1);
    else if (data === "k" || matchesKey(data, "up")) this.selected = Math.max(0, this.selected - 1);
    this.redraw();
    return true;
  }

  view(): View {
    const fg = this.ctx.ui.theme.fg.bind(this.ctx.ui.theme);
    return {
      title: "Reasoning effort", about: clean(this.choice?.id ?? ""),
      rows: this.levels.map(level => ({ title: level, status: level === this.ctx.thinkingLevel ? "current" : undefined })),
      selected: this.selected, pick: index => this.pick(index),
      hint: fg("muted", "This conversation"), keys: [binding(this.ctx.ui.theme, "j k move"), binding(this.ctx.ui.theme, "Enter choose")],
    };
  }
}

type Call = {
  name: string; args?: Record<string, unknown>; status: "running" | "done" | "failed" | "no result"; via?: string; result?: string;
  output?: { text: string; folded: string };
};
type Entry = Row & { more: () => View };
type Match = { text: string; at: number; length: number; cut: boolean };
const looks: Record<Call["status"], [string, Color]> = {
  done: ["ok", "muted"], failed: ["failed", "error"], running: ["running", "syntaxType"], "no result": ["no result", "muted"],
};
const reach: Record<string, string> = {
  direct: "declared to the model", "model-only": "declared to the model", codemode: "called from scripts",
  deferred: "found by tool search", hidden: "not reachable",
};

const LIMIT = 20000;
const PER_RESULT = 64_000, TOTAL = 4_000_000;
// Keep match offsets in the original text: lowercase İ would otherwise take up two characters.
const fold = (text: string) => text.replaceAll("İ", "i").toLowerCase();
const excerpt = (text: string) => cleanLines(text.slice(0, LIMIT)) + (text.length > LIMIT ? "\n… cut short here" : "");

/** Recorded calls and the tool inventory. Read only: it never turns a tool on or off. */
export class Tools {
  open = false;
  private query = "";
  private selected = 0;
  private detail?: View;
  private seen?: { leaf: string | null; calls: Call[] };
  private filtered?: { idle: boolean; lead: string; query: string; rows: Entry[]; partial: boolean };

  constructor(private pi: ExtensionAPI, private ctx: ExtensionContext, private redraw: () => void) {}

  // Pi appends entries and never edits them, so the newest one identifies the list.
  get calls() {
    const { sessionManager } = this.ctx;
    const leaf = sessionManager.getLeafId();
    if (this.seen?.leaf === leaf) return this.seen.calls;
    const calls: Call[] = [];
    const open = new Map<string, Call>();
    for (const entry of sessionManager.getBranch()) {
      if (entry.type !== "message") continue;
      const { message } = entry;
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type !== "toolCall") continue;
          const call: Call = { name: part.name, args: part.arguments, status: "no result" };
          calls.push(call);
          open.set(part.id, call);
        }
      } else if (message.role === "toolResult") {
        const call = open.get(message.toolCallId);
        if (!call) continue;
        call.status = message.isError ? "failed" : "done";
        call.result = message.content.map(part => part.type === "text" ? part.text : "[image]").join("\n");
        calls.push(...(message.nestedCalls?.calls ?? []).map((nested): Call => ({
          name: nested.name, args: nested.arguments, via: call.name, result: nested.error,
          status: nested.status === "ok" ? "done" : nested.status === "error" ? "failed" : "no result",
        })));
      }
    }
    this.filtered = undefined;
    this.seen = { leaf, calls };
    return calls;
  }

  show(query = "") {
    this.open = true;
    this.query = clean(query);
    this.selected = 0;
    this.detail = undefined;
    this.redraw();
  }
  hide() {
    this.open = false;
    this.detail = undefined;
  }

  /** Only index output on demand. The prompt also counts calls on every turn, even with Tools closed. */
  private recorded(words: string[]) {
    const calls = this.calls, idle = this.ctx.isIdle(), { lead } = route(this.ctx), { query } = this;
    const cached = this.filtered;
    if (cached?.idle === idle && cached.lead === lead && cached.query === query) return cached;
    const phrase = words.join(" ");
    const rows: Entry[] = [];
    let left = TOTAL, partial = false;
    for (let i = calls.length - 1; i >= 0; i--) {
      const call = calls[i];
      const args = Object.entries(call.args ?? {});
      const subject = ["path", "command", "query", "pattern", "url", "agent"].map(key => call.args?.[key]).find(v => typeof v === "string")
        ?? args.find(([, value]) => typeof value === "string")?.[1] ?? "";
      const title = call.name + " " + String(subject).slice(0, 300);
      const [status, color] = looks[call.status === "no result" && !idle ? "running" : call.status];
      const detail = (call.via ? "Called by " + call.via : "Recorded call") + " · " + lead;
      let match: Match | undefined, snippet: string | undefined;
      if (words.length) {
        const result = call.result ?? "";
        const size = Math.min(result.length, PER_RESULT, left);
        left -= size;
        if (size < result.length) partial = true;
        if (size && !call.output) {
          const text = cleanLines(result.slice(0, size));
          call.output = { text, folded: fold(text) };
        }
        const label = fold(clean([title, detail, status, call.status].join(" ")));
        const missing = words.filter(word => !label.includes(word));
        const { text = "", folded = "" } = call.output ?? {};
        if (!missing.every(word => folded.includes(word))) continue;
        // Prefer the whole phrase. A mixed filter such as "read timeout" may name the call as well.
        const target = folded.includes(phrase) ? phrase : missing[0];
        if (target) {
          const at = folded.indexOf(target);
          match = { text, at, length: target.length, cut: size < result.length };
          const start = Math.max(at - 10, text.lastIndexOf("\n", at - 1) + 1);
          snippet = "Result · " + (start && text[start - 1] !== "\n" ? "…" : "") + text.slice(start, at + 100).split("\n", 1)[0];
        }
      }
      rows.push({ title, tool: call.name, detail: snippet ?? detail, status, color, more: () => this.callView(call, detail, color, status, match) });
    }
    return this.filtered = { idle, lead, query, rows, partial };
  }

  private callView(call: Call, detail: string, color: Color, status: string, match?: Match): View {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const scroll = { offset: 0 };
    const shortened = match ? match.cut || match.text.length > LIMIT : (call.result?.length ?? 0) > LIMIT;
    const hint = match ? "Result match" + (shortened ? " · excerpt" : "") + " · read only" : "Read only";
    let drawn: { width: number; rows: string[] } | undefined;
    return {
      title: "Tool call", about: call.name, head: [fg("muted", detail + " · ") + fg(color, status)], scroll,
      hint: fg("muted", hint), keys: [binding(theme, "j k scroll")], leave: "Esc back",
      foot: shortened ? "This is an excerpt. A word missing here may still be in the output." : undefined,
      text: width => {
        if (drawn?.width === width) return drawn.rows;
        const rows = Object.entries(call.args ?? {}).flatMap(([key, value]) => wrapTextWithAnsi(
          fg("muted", clean(key) + "  ") + fg("text", excerpt(typeof value === "string" ? value : JSON.stringify(value) ?? "")), width));
        if (match) {
          const { text, at, length, cut } = match;
          const start = Math.max(0, Math.min(at - LIMIT / 2, text.length - LIMIT));
          const before = (start ? "… earlier output omitted\n" : "") + text.slice(start, at);
          const after = text.slice(at + length, start + LIMIT) + (cut || start + LIMIT < text.length ? "\n… cut short here" : "");
          rows.push("");
          scroll.offset = rows.length + wrapTextWithAnsi(before, width).length - 2;
          rows.push(...wrapTextWithAnsi(fg("muted", before) + theme.bg("searchMatchBg", fg("searchMatchText", text.slice(at, at + length))) + fg("muted", after), width));
        } else if (call.result) rows.push("", ...wrapTextWithAnsi(fg("muted", excerpt(call.result)), width));
        drawn = { width, rows };
        return rows;
      },
    };
  }

  private entries() {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const calls = this.calls;
    const back = { hint: fg("muted", "Read only"), keys: [], leave: "Esc back" };
    const words = fold(this.query).trim().split(/\s+/).filter(Boolean);
    const recorded = this.recorded(words);
    const active = new Set(this.pi.getActiveTools());
    const inventory = this.pi.getAllTools().map(tool => {
      const on = active.has(tool.name);
      const { source } = tool.sourceInfo;
      const origin = source === "builtin" ? "Built-in" : "Extension · " + clean(source.replace(/^npm:/, ""));
      const how = !on && /direct|model-only/.test(tool.exposure) ? "not declared" : reach[tool.exposure];
      const status = on ? "active" : /codemode|deferred/.test(tool.exposure) ? "deferred" : tool.exposure === "hidden" ? "hidden" : "off";
      const color: Color = on ? "toolTitle" : "muted";
      return {
        title: tool.name, tool: tool.name, detail: origin + " · " + how, status, color,
        more: (): View => ({
          ...back, title: "Tool", about: tool.name, head: [fg("muted", origin + " · " + how + " · ") + fg(color, status)], scroll: { offset: 0 },
          text: width => {
            const mine = calls.filter(call => call.name === tool.name);
            return [
              cleanLines(tool.description), "",
              fg("muted", mine.length + (mine.length === 1 ? " call" : " calls") + " recorded, " + mine.filter(call => call.status === "failed").length + " failed"),
              ...(tool.namespace ? [fg("muted", "Namespace: " + clean(tool.namespace.name))] : []),
            ].flatMap(line => wrapTextWithAnsi(line, width));
          },
          foot: "This list is not a permission boundary.",
        }),
      };
    }).sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || a.title.localeCompare(b.title));
    const tools = inventory.filter(row => {
      const text = fold([row.title, row.detail, row.status].join(" "));
      return words.every(word => text.includes(word));
    });
    return { rows: [...recorded.rows, ...tools], partial: recorded.partial };
  }

  input(data: string) {
    if (!this.open) return false;
    if (matchesKey(data, "escape") && this.detail) this.detail = undefined;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+alt+t")) this.hide();
    else {
      const step = matchesKey(data, "down") || matchesKey(data, "ctrl+n") ? 1 : matchesKey(data, "up") || matchesKey(data, "ctrl+p") ? -1
        : matchesKey(data, "pageDown") ? 5 : matchesKey(data, "pageUp") ? -5 : 0;
      if (this.detail) this.detail.scroll!.offset += step || (data === "j" ? 1 : data === "k" ? -1 : 0);
      else if (step) this.selected = Math.max(0, Math.min(this.entries().rows.length - 1, this.selected + step));
      else if (matchesKey(data, "enter")) this.detail = this.entries().rows[this.selected]?.more();
      else {
        const typed = decodePrintableKey(data) ?? (/^[^\x00-\x1f\x7f-\x9f]+$/.test(data) ? data : "");
        if (matchesKey(data, "backspace")) this.query = this.query.slice(0, -1);
        else if (matchesKey(data, "ctrl+u")) this.query = "";
        else if (typed) this.query += typed;
        else return true;
        this.selected = 0;
      }
    }
    this.redraw();
    return true;
  }

  view(): View {
    if (this.detail) return this.detail;
    const fg = this.ctx.ui.theme.fg.bind(this.ctx.ui.theme);
    const { rows, partial } = this.entries();
    return {
      title: "Tools", about: "calls, results and inventory", brief: "calls",
      query: { text: this.query, ghost: "Filter calls, recorded results or inventory…", results: true },
      foot: "This conversation branch only. No other sessions, no logs.",
      head: partial ? [fg("warning", "Partial results · first 64k per call · 4M total, newest first")] : [],
      rows, selected: this.selected, empty: partial ? "No match in searched text." : "No matching calls, results or tools.",
      pick: index => { this.selected = index; this.input("\r"); },
      hint: fg("muted", this.query ? "Ctrl-U clear" : "Not a permission list"), keys: [binding(this.ctx.ui.theme, "↑ ↓ move"), binding(this.ctx.ui.theme, "Enter details")],
    };
  }
}
