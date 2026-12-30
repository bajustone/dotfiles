/** Local observation only. Never submit a prompt or call mutating subagent methods. */
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

type State = "idle" | "working" | "waiting" | "done" | "error" | "stopped";
type Row = { key: string; title: string; detail: string[] };
type Data = Record<string, unknown>;
const object = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const clean = (s: unknown) => typeof s === "string"
  ? s.slice(0, 240).replace(/[\ud800-\udfff]/gu, "�").replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").trim() : "";
const rpc = "subagents:rpc:v1:";

function project(data: Data) {
  const fleet = data.fleet;
  if (!object(fleet) || fleet.version !== 1 || !Array.isArray(fleet.entries) ||
      !count(fleet.totalActive) || fleet.totalActive < fleet.entries.length || data.isError) return;
  const rows: Row[] = [];
  const keys = new Set<string>();
  for (const e of fleet.entries.slice(0, 32)) {
    if (!object(e) || typeof e.key !== "string" || !e.key || !clean(e.agent)) continue;
    if (keys.has(e.key)) return; // Without a unique key an open detail could silently change owner.
    keys.add(e.key);
    const name = [clean(e.agent), clean(e.role)].filter(Boolean).join(" · ");
    const model = [clean(e.model), clean(e.effort)].filter(Boolean).join(" · ");
    rows.push({
      key: "active:" + e.key,
      title: name + " · active",
      detail: [
        model || "Model not reported",
        clean(e.goal) && "Goal: " + clean(e.goal),
        clean(e.activity) && "Now: " + clean(e.activity),
        object(e.tokens) && count(e.tokens.total) ? "Tokens: " + e.tokens.total : "",
        count(e.startedAt) && e.startedAt < 8.64e15 ? "Started: " + new Date(e.startedAt).toLocaleTimeString() : "",
        "Permissions not reported by fleet status.",
      ].filter(Boolean),
    });
  }
  const omitted = fleet.totalActive - rows.length;
  const recent = data.asyncSnapshot;
  let partial = false;
  if (object(recent) && recent.version === 1 && Array.isArray(recent.runs)) {
    const limits = recent.omitted;
    partial = recent.runs.length > 12 ||
      (object(limits) && !!(limits.runs || limits.children || limits.byteLimitExceeded));
    for (const r of recent.runs.slice(0, 12)) {
      if (!object(r) || typeof r.id !== "string" ||
          !["complete", "failed", "partial", "paused", "stopped", "rejected"].includes(String(r.state))) continue;
      rows.push({
        key: "recent:" + r.id,
        title: (clean(r.agent) || clean(r.label) || "Background run") + " · " + clean(r.state),
        detail: ["Recent run · " + clean(r.id), clean(r.progressText), "Outcome is not a check or approval."].filter(Boolean),
      });
    }
  }
  // Give identical labels distinguishable numbers without exposing internal keys.
  const names = rows.map(row => row.title);
  for (const [i, row] of rows.entries()) {
    if (names.indexOf(row.title) !== names.lastIndexOf(row.title)) row.title += " · #" + (i + 1);
  }
  return { rows, total: fleet.totalActive, omitted, partial };
}

export class Agents {
  state: State = "idle";
  waiting = false;
  failed = false;
  open = false;
  private selected = 0;
  private detail?: Row;
  private scroll = 0;
  private summary?: ReturnType<typeof project>;
  private note = "Checking pi-subagents…";
  private stopped = false;
  private pending?: Promise<void>;
  private reconcile?: ReturnType<typeof setTimeout>;
  private again = false;
  private connected = false;
  private timer?: ReturnType<typeof setTimeout>;
  private cancel?: () => void;
  private off: Array<() => void> = [];
  private report?: (state: State, children: number | undefined, engine: Record<"model" | "effort" | "usage", string>) => void;
  private readonly id: string;

  constructor(private pi: ExtensionAPI, private ctx: ExtensionContext, private redraw: () => void) {
    this.id = ctx.sessionManager.getSessionId();
    this.off.push(pi.events.on(rpc + "ready", () => this.refresh()));
    for (const event of [
      "jobs-changed", "async-started", "async-complete", "child-status", "process-terminal",
      "slash:started", "slash:update", "slash:response", "foreground-complete",
    ]) {
      this.off.push(pi.events.on("subagent:" + event, () => this.refresh()));
    }
    this.refresh();
  }

  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.reconcile);
    this.cancel?.();
    for (const off of this.off) off();
    this.report = undefined;
  }

  connect(report: NonNullable<Agents["report"]>) {
    this.report = report;
    this.update();
  }

  private get status(): State { return this.waiting && this.state === "working" ? "waiting" : this.state; }

  update() {
    if (this.stopped) return;
    const { model } = this.ctx;
    const used = this.ctx.getContextUsage()?.percent;
    // Only short, plain values may enter tmux options and formats.
    this.report?.(this.status, this.summary?.total, {
      model: model && /^[\w.:/@+-]{1,64}$/.test(model.id) ? model.id : "",
      effort: model?.reasoning ? this.pi.getThinkingLevel() : "",
      usage: typeof used === "number" && used >= 0 ? Math.round(used) + "%" : "",
    });
    if (this.open) this.redraw();
  }

  // The extension bus is in-process. Only request the current lead's public,
  // untargeted summary; never read sessions, transcripts or run directories.
  private request(method: "ping" | "status") {
    const requestId = randomUUID();
    return new Promise<Data | undefined>(resolve => {
      const finish = (data?: Data) => {
        clearTimeout(timeout);
        off();
        this.cancel = undefined;
        resolve(data);
      };
      const off = this.pi.events.on(rpc + "reply:" + requestId, reply => {
        if (!object(reply) || reply.version !== 1 || reply.requestId !== requestId) return;
        finish(reply.success === true && object(reply.data) ? reply.data : undefined);
      });
      const timeout = setTimeout(finish, 1000);
      this.cancel = finish;
      try { this.pi.events.emit(rpc + "request", { version: 1, requestId, method, params: {} }); }
      catch { finish(); }
    });
  }

  refresh() {
    if (this.stopped || this.timer) return;
    if (this.pending) { this.again = true; return; }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.read();
    }, 250);
  }

  private read() {
    if (this.pending) return this.pending;
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.reconcile);
    return this.pending = this.sample().finally(() => {
      this.pending = undefined;
      if (this.again) { this.again = false; this.refresh(); }
      // Completion events are hints, not a durable log. Reconcile known active
      // children even when the user is looking at another task.
      if (this.stopped) return;
      if (this.summary?.total) this.reconcile = setTimeout(() => this.refresh(), 5000);
      else if (this.connected && !this.summary) this.reconcile = setTimeout(() => this.refresh(), 15000);
    });
  }

  private async sample() {
    const ping = await this.request("ping");
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id) return;
    const linked = ping?.version === 1 && object(ping.session) && ping.session.sessionId === this.id &&
      object(ping.capabilities) && object(ping.capabilities.fleetStatus) && ping.capabilities.fleetStatus.version === 1;
    if (linked) this.connected = true;
    const data = linked ? await this.request("status") : undefined;
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id) return;
    const previous = this.summary?.rows[this.selected]?.key;
    this.summary = data && project(data);
    this.note = this.summary ? "" : "Child status unavailable · r retry";
    const index = this.summary?.rows.findIndex(row => row.key === previous) ?? -1;
    this.selected = Math.max(0, index);
    // A detail is pinned to its original opaque identity, not a moving index.
    if (this.detail) this.detail = this.summary?.rows.find(row => row.key === this.detail?.key)
      ?? { key: this.detail.key, title: "No longer listed", detail: ["Esc returns to the list."] };
    this.update();
  }

  private header() {
    const lead = this.ctx.sessionManager.getSessionName() || this.ctx.cwd;
    const model = this.ctx.model;
    return [
      "Agents · " + this.status + " · lead " + this.id.slice(-8),
      clean(lead),
      model ? clean(model.provider + "/" + model.id) + " · " + (this.ctx.thinkingLevel || "off") : "No model",
      this.note || (this.summary!.total + " active entries" + (this.summary!.omitted ? " · " + this.summary!.omitted + " omitted" : "")
        + (this.summary!.partial ? " · recent results limited" : "")),
    ];
  }

  async snapshot() {
    await this.read();
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id) throw Error();
    const lines = this.header();
    for (const row of this.summary?.rows ?? []) lines.push("", row.title, ...row.detail.map(line => "  " + line));
    return lines;
  }

  input(data: string) {
    if (!this.open) {
      if (!matchesKey(data, "f7")) return false;
      this.open = true;
      this.refresh();
    } else if (matchesKey(data, "f7") || matchesKey(data, "ctrl+c")) {
      this.open = false;
    } else if (matchesKey(data, "escape") || data === "q") {
      if (this.detail) this.detail = undefined;
      else this.open = false;
    } else if (data === "r") this.refresh();
    else if (matchesKey(data, "enter") && !this.detail) this.detail = this.summary?.rows[this.selected];
    else {
      const delta = data === "j" || matchesKey(data, "down") ? 1 : data === "k" || matchesKey(data, "up") ? -1 : 0;
      if (this.detail) this.scroll = Math.max(0, this.scroll + delta);
      else this.selected = Math.max(0, Math.min((this.summary?.rows.length ?? 0) - 1, this.selected + delta));
    }
    if (!this.open) this.detail = undefined;
    if (!this.detail) this.scroll = 0;
    this.redraw();
    return true;
  }

  render(width: number, height: number) {
    const fg = this.ctx.ui.theme.fg.bind(this.ctx.ui.theme);
    const [title, lead, model, summary] = this.header();
    const lines = [fg("accent", title), lead, fg("muted", model), summary];
    const capacity = Math.max(2, Math.min(12, height - 9));
    if (this.detail) {
      const body = [this.detail.title, ...this.detail.detail].flatMap(line => wrapTextWithAnsi(line, Math.max(1, width)));
      this.scroll = Math.min(this.scroll, Math.max(0, body.length - capacity));
      lines.push(...body.slice(this.scroll, this.scroll + capacity));
    } else {
      const rows = this.summary?.rows ?? [];
      const first = Math.max(0, this.selected - capacity + 1);
      rows.slice(first, first + capacity).forEach((row, i) => {
        lines.push(first + i === this.selected ? fg("accent", "› " + row.title) : "  " + row.title);
      });
    }
    lines.push(fg("muted", "F7 close · then F8 to stop lead"));
    lines.push(fg("muted", this.detail ? "Esc back · j/k scroll · read only" : "Esc close · j/k · Enter details · r refresh"));
    return lines.map(line => truncateToWidth(line, width));
  }
}

export function observe(pi: ExtensionAPI, current: () => Agents | undefined) {
  const start = () => {
    const a = current();
    if (a) { a.state = "working"; a.failed = false; a.update(); }
  };
  pi.on("agent_start", start);
  pi.on("agent_end", event => {
    const a = current();
    if (!a) return;
    const reply = event.messages.findLast(m => m.role === "assistant");
    a.failed = reply?.role === "assistant" && reply.stopReason === "error";
  });
  pi.on("agent_settled", event => {
    const a = current();
    if (!a) return;
    a.state = event.aborted ? "stopped" : a.failed ? "error" : "done";
    a.update();
    a.refresh();
  });
  const changed = () => current()?.update();
  pi.on("model_select", changed);
  pi.on("thinking_level_select", changed);
  pi.on("turn_end", changed);
  pi.on("session_compact", changed);
  pi.on("ui_prompt_start", () => {
    const a = current();
    if (a) { a.waiting = true; a.update(); }
  });
  pi.on("ui_prompt_end", () => {
    const a = current();
    if (a) { a.waiting = false; a.update(); }
  });
  const refresh = (e: { toolName: string }) => { if (e.toolName === "subagent" || e.toolName === "subagent_workflow") current()?.refresh(); };
  pi.on("tool_execution_start", refresh);
  pi.on("tool_execution_update", refresh);
  pi.on("tool_execution_end", refresh);
}
