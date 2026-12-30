/** This lead only: its model and effort, chosen from the paired Neovim, and what its tools did. */
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { clean, cleanLines, type Color, route, type Row, type View } from "./modal.ts";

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
      hint: fg("muted", "This conversation"), keys: [fg("muted", "j/k move"), fg("border", "↵ choose")],
    };
  }
}

type Call = { name: string; args?: Record<string, unknown>; status: "running" | "done" | "failed" | "no result"; via?: string; result?: string };
const looks: Record<Call["status"], [string, Color]> = {
  done: ["✓ done", "success"], failed: ["failed", "error"], running: ["running", "warning"], "no result": ["no result", "muted"],
};
const reach: Record<string, string> = {
  direct: "declared to the model", "model-only": "declared to the model", codemode: "called from scripts",
  deferred: "found by tool search", hidden: "not reachable",
};

const LIMIT = 20000;
const excerpt = (text: string) => cleanLines(text.slice(0, LIMIT)) + (text.length > LIMIT ? "\n… cut short here" : "");

/** Recorded calls and the tool inventory. Read only: it never turns a tool on or off. */
export class Tools {
  open = false;
  private query = "";
  private selected = 0;
  private detail?: View;
  private seen?: { leaf: string | null; calls: Call[] };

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

  private entries(): Array<Row & { more: () => View }> {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const { lead } = route(this.ctx);
    const calls = this.calls;
    const back = { hint: fg("muted", "Read only"), keys: [], leave: "Esc back" };
    const recorded = calls.map(call => {
      const args = Object.entries(call.args ?? {});
      const subject = ["path", "command", "query", "pattern", "url", "agent"].map(key => call.args?.[key]).find(v => typeof v === "string")
        ?? args.find(([, value]) => typeof value === "string")?.[1] ?? "";
      const [status, color] = looks[call.status === "no result" && !this.ctx.isIdle() ? "running" : call.status];
      const detail = (call.via ? "Called by " + call.via : "Recorded call") + " · " + lead;
      return {
        title: call.name + " " + String(subject).slice(0, 300), detail, status, color,
        more: (): View => ({
          ...back, title: "Tool call", about: call.name, head: [fg("muted", detail + " · ") + fg(color, status)], scroll: { offset: 0 },
          text: width => [
            ...args.map(([key, value]) => fg("muted", clean(key) + "  ") + fg("text", excerpt(typeof value === "string" ? value : JSON.stringify(value) ?? ""))),
            ...(call.result ? ["", fg("muted", excerpt(call.result))] : []),
          ].flatMap(line => wrapTextWithAnsi(line, width)),
        }),
      };
    }).reverse();
    const active = new Set(this.pi.getActiveTools());
    const inventory = this.pi.getAllTools().map(tool => {
      const on = active.has(tool.name);
      const { source } = tool.sourceInfo;
      const origin = source === "builtin" ? "Built-in" : "Extension · " + clean(source.replace(/^npm:/, ""));
      const how = !on && /direct|model-only/.test(tool.exposure) ? "not declared" : reach[tool.exposure];
      const status = on ? "active" : /codemode|deferred/.test(tool.exposure) ? "deferred" : tool.exposure === "hidden" ? "hidden" : "off";
      const color: Color = on ? "toolTitle" : status === "deferred" ? "syntaxType" : "muted";
      return {
        title: tool.name, detail: origin + " · " + how, status, color,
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
    const words = this.query.toLowerCase().split(/\s+/);
    return [...recorded, ...inventory].filter(row => {
      const text = [row.title, row.detail, row.status].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
  }

  input(data: string) {
    if (!this.open) return false;
    if (matchesKey(data, "escape") && this.detail) this.detail = undefined;
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+alt+t")) this.hide();
    else {
      const step = matchesKey(data, "down") || matchesKey(data, "ctrl+n") ? 1 : matchesKey(data, "up") || matchesKey(data, "ctrl+p") ? -1
        : matchesKey(data, "pageDown") ? 5 : matchesKey(data, "pageUp") ? -5 : 0;
      if (this.detail) this.detail.scroll!.offset += step || (data === "j" ? 1 : data === "k" ? -1 : 0);
      else if (step) this.selected = Math.max(0, Math.min(this.entries().length - 1, this.selected + step));
      else if (matchesKey(data, "enter")) this.detail = this.entries()[this.selected]?.more();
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
    return {
      title: "Tools", about: "calls and inventory", brief: "calls",
      query: { text: this.query, ghost: "Filter calls or inventory…" },
      rows: this.entries(), selected: this.selected, empty: "No match. Try another name.",
      pick: index => { this.selected = index; this.input("\r"); },
      hint: fg("muted", "Not a permission list"), keys: [fg("muted", "↑ ↓ move"), fg("border", "↵ details")],
    };
  }
}
