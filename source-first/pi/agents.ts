/** Observe children without controlling them. The optional tool hold applies only to this lead. */
import { createHash, randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ActivityObserver, isTerminalState, type LeadState as State } from "./activity.ts";
import { log } from "./log.ts";
import { binding, type Color, route, type View } from "./modal.ts";

// The title and detail lines also go to Neovim; the rest is for the pop-up.
type Row = {
  key: string; title: string; detail: string[];
  name: string; state: string; model?: string; goal?: string; now?: string;
};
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
      name, state: "active", model, goal: clean(e.goal), now: clean(e.activity),
      detail: [
        model || "Model not reported",
        clean(e.goal) && "Goal: " + clean(e.goal),
        clean(e.activity) && "Now: " + clean(e.activity),
        count(e.startedAt) && e.startedAt < 8.64e15 ? "Started: " + new Date(e.startedAt).toLocaleTimeString() : "",
        "Permissions not reported by fleet status.",
      ].filter(Boolean),
    });
  }
  const omitted = fleet.totalActive - rows.length;
  const recent = data.asyncSnapshot;
  const running: string[] = [];
  let partial = false, recentComplete = false;
  if (object(recent) && recent.version === 1 && Array.isArray(recent.runs)) {
    const limits = recent.omitted;
    partial = recent.runs.length > 12 ||
      (object(limits) && !!(limits.runs || limits.children || limits.byteLimitExceeded));
    recentComplete = !partial && recent.runs.every(r => object(r) && typeof r.id === "string" && !!r.id && typeof r.state === "string") &&
      new Set(recent.runs.map(r => r.id)).size === recent.runs.length;
    for (const r of recent.runs.slice(0, 12)) {
      if (!object(r) || typeof r.id !== "string" || !r.id) continue;
      if (r.state === "running" || r.state === "queued") running.push("recent:" + r.id);
      if (!isTerminalState(r.state)) continue;
      const name = clean(r.agent) || clean(r.label) || "Background run";
      rows.push({
        key: "recent:" + r.id,
        title: name + " · " + clean(r.state),
        name, state: clean(r.state), now: clean(r.progressText),
        detail: ["Recent run · " + clean(r.id), clean(r.progressText), "Outcome is not a check or approval."].filter(Boolean),
      });
    }
  }
  // Give identical labels distinguishable numbers without exposing internal keys.
  const names = rows.map(row => row.title);
  for (const [i, row] of rows.entries()) {
    if (names.indexOf(names[i]) === names.lastIndexOf(names[i])) continue;
    row.title += " · #" + (i + 1);
    row.name += " · #" + (i + 1);
  }
  return { rows, total: fleet.totalActive, omitted, partial, recentComplete, running };
}

export class Agents {
  state: State = "idle";
  waiting = false;
  asks = false; // a question was kept while Pi was closed, and no run waits for it
  failed = false;
  open = false;
  private selected = 0;
  private detail?: Row;
  private scroll = { offset: 0 };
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
  private report?: (state: State, children: number | undefined, shell: boolean) => void;
  private shell?: string; // your own ! command while it runs. Pi has no state for it
  private activity?: ActivityObserver;
  private sampled = false;
  private health?: string; // logged when it changes, not at every sample
  private trouble?: string;
  private readonly id: string;
  // A confirmation names this particular adapter and lead run, even across a
  // /reload of the same session. Never store or automatically replay a hold.
  private readonly roster = randomUUID();
  private ticket = randomUUID();
  private shown?: string; // the recipient that ticket was given out under
  private hold = false;

  get held() { return this.hold; }

  invalidateTicket() { this.ticket = randomUUID(); }

  /** The recipient as the prompt names it now: a renamed tab, not the task. */
  private get recipient() { return clean(route(this.ctx).lead); }

  setHold(held: boolean, ticket: string | undefined) {
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id ||
        ticket !== this.ticket || this.recipient !== this.shown || this.hold === held) return "Lead changed. Refresh before confirming.";
    if (!held && (!this.ctx.isIdle() || this.ctx.hasPendingMessages())) return "Wait for the lead and its queue to finish before handback.";
    this.hold = held;
    this.invalidateTicket();
    this.update();
    this.activity?.tools(held);
  }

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
    this.stopActivity();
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

  startActivity() {
    if (this.stopped || this.activity || this.ctx.sessionManager.getSessionId() !== this.id) return;
    this.activity = new ActivityObserver(this.ctx, this.status, this.roster);
    if (this.sampled) this.activity.fleet(this.summary);
  }

  stopActivity() {
    this.activity?.close();
    this.activity = undefined;
  }

  recordTool(message: Parameters<ActivityObserver["tool"]>[0], ctx: ExtensionContext) {
    if (this.activity && ctx.sessionManager.getSessionId() === this.id) this.activity.tool(message);
  }

  get status(): State { return (this.state === "working" ? this.waiting : this.asks) ? "waiting" : this.state; }

  shellStarted(command: string) { this.shell = command; this.update(); }
  /** Also called for commands that are drawn again from the history. */
  shellEnded(command: unknown) {
    if (this.shell === undefined || command !== this.shell) return;
    this.shell = undefined;
    this.update();
  }

  update() {
    if (this.stopped) return;
    this.activity?.lead(this.status);
    this.report?.(this.status, this.summary?.total, this.shell !== undefined);
    this.redraw(); // The title and the prompt show them even while the list is closed.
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
        const data = reply.success === true && object(reply.data) ? reply.data : undefined;
        if (!data) this.trouble = "agents.rejected";
        finish(data);
      });
      const timeout = setTimeout(() => { this.trouble = "agents.no_reply"; finish(); }, 1000);
      this.cancel = finish;
      try { this.pi.events.emit(rpc + "request", { version: 1, requestId, method, params: {} }); }
      catch { this.trouble = "agents.rejected"; finish(); }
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
    this.trouble = undefined;
    const ping = await this.request("ping");
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id) return;
    const linked = ping?.version === 1 && object(ping.session) && ping.session.sessionId === this.id &&
      object(ping.capabilities) && object(ping.capabilities.fleetStatus) && ping.capabilities.fleetStatus.version === 1;
    if (linked) this.connected = true;
    const data = linked ? await this.request("status") : undefined;
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id) return;
    const previous = this.summary?.rows[this.selected]?.key;
    this.summary = data && project(data);
    this.sampled = true;
    const health = this.summary ? "agents.ok" : this.trouble ?? (linked ? "agents.bad_data" : "agents.mismatch");
    if (health !== this.health) log.write(this.health = health);
    this.activity?.fleet(this.summary);
    this.note = this.summary ? "" : "Child status unavailable · r retry";
    const index = this.summary?.rows.findIndex(row => row.key === previous) ?? -1;
    this.selected = Math.max(0, index);
    // A detail is pinned to its original opaque identity, not a moving index.
    if (this.detail) this.detail = this.summary?.rows.find(row => row.key === this.detail?.key)
      ?? { key: this.detail.key, title: "", name: "Agent", state: "no longer listed", detail: ["Esc returns to the list."] };
    this.update();
  }

  /** Active entries, or undefined while nobody has reported any. */
  get total() { return this.summary?.total; }

  private modelLabel() {
    const model = this.ctx.model;
    return model ? clean(model.provider + "/" + model.id) + " · " + (this.ctx.thinkingLevel || "off") : "No model";
  }

  private header() {
    const lead = this.ctx.sessionManager.getSessionName() || this.ctx.cwd;
    return [
      "Agents · " + this.status + " · lead " + this.id.slice(-8),
      clean(lead),
      this.modelLabel(),
      this.note || (this.summary!.total + " active entries" + (this.summary!.omitted ? " · " + this.summary!.omitted + " omitted" : "")
        + (this.summary!.partial ? " · recent results limited" : "")),
    ];
  }

  async snapshot(structured = false) {
    await this.read();
    if (this.stopped || this.ctx.sessionManager.getSessionId() !== this.id) throw Error();
    // Keep the old string protocol for editors running before this update.
    if (structured) {
      const s = this.summary;
      const name = this.recipient;
      // Someone who agreed to one name has not agreed to another.
      if (name !== this.shown) { this.shown = name; this.invalidateTicket(); }
      return {
        version: 1, observed: Date.now(), total: s?.total ?? null, omitted: s?.omitted ?? 0,
        partial: s?.partial ?? false,
        lead: { id: this.id.slice(-8), name, state: this.status, model: this.modelLabel(),
          held: this.held, ticket: this.ticket, busy: !this.ctx.isIdle() || this.ctx.hasPendingMessages() },
        rows: (s?.rows ?? []).map(row => ({
          id: createHash("sha256").update(this.roster).update(row.key).digest("hex"),
          name: row.name, state: row.state, subject: row.goal || row.now || row.model || "", detail: row.detail,
        })),
      };
    }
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
      if (this.detail) this.scroll.offset += delta;
      else this.selected = Math.max(0, Math.min((this.summary?.rows.length ?? 0) - 1, this.selected + delta));
    }
    if (!this.open) this.detail = undefined;
    if (!this.detail) this.scroll.offset = 0;
    this.redraw();
    return true;
  }

  view(): View {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const { lead } = route(this.ctx);
    if (this.detail) {
      const { name, state, model, now, detail } = this.detail;
      const said = now ? [now, "", ...detail.filter(line => line !== now && line !== "Now: " + now && line !== model)] : detail;
      return {
        title: name, about: state,
        head: [fg("muted", "Reports to ") + fg("text", lead), ...(model ? [fg("muted", "Model ") + fg("text", model)] : [])],
        text: width => said.flatMap((line, i) => wrapTextWithAnsi(fg(now && i ? "muted" : "text", line), width)),
        scroll: this.scroll,
        foot: "Inspecting a child does not redirect your prompt.",
        hint: fg("muted", "Read only"), keys: [binding(theme, "j k scroll"), binding(theme, "F7 close")], leave: "Esc back",
      };
    }
    const { summary } = this;
    const limits = summary && [summary.omitted ? summary.omitted + " omitted" : "", summary.partial ? "recent results limited" : ""];
    return {
      title: "Agents", about: summary ? summary.total + " active" : "status unknown",
      head: [fg("muted", ["Reporting to " + lead + ", now " + this.status, ...(limits ?? [])].filter(Boolean).join(" · "))],
      rows: summary?.rows.map(row => ({
        title: row.name, detail: row.goal || row.now || "Nothing reported yet", status: row.state,
        color: ({ active: "toolTitle", complete: "success", failed: "error", rejected: "error" } as Record<string, Color>)[row.state] ?? "warning",
      })) ?? [],
      empty: this.note || "No agents here yet. Ask " + lead + " to delegate.",
      selected: this.selected,
      pick: index => { this.selected = index; this.input("\r"); },
      // F8 is not read here, so that it can never look like stopping a child.
      hint: fg("muted", "r refresh" + (this.state === "working" ? " · Esc, then F8 stops " + lead : "")),
      keys: [binding(theme, "↑ ↓ move"), binding(theme, "Enter details")],
    };
  }
}

export function observe(pi: ExtensionAPI, current: () => Agents | undefined) {
  const start = () => {
    const a = current();
    if (a) { a.invalidateTicket(); a.state = "working"; a.failed = false; a.update(); }
  };
  pi.on("agent_start", start);
  pi.on("session_tree", () => current()?.invalidateTicket());
  // Reject new calls, never queue them. Already admitted tools, independent
  // jobs, user shell commands and children are outside this guard.
  pi.on("tool_call", () => {
    if (current()?.held) return { block: true, reason: "Operator takeover: lead tools held. Do not retry. Wait for new instructions." };
  });
  pi.on("agent_end", event => {
    const a = current();
    if (!a) return;
    const reply = event.messages.findLast(m => m.role === "assistant");
    a.failed = reply?.role === "assistant" && reply.stopReason === "error";
  });
  pi.on("agent_settled", event => {
    const a = current();
    if (!a) return;
    a.invalidateTicket();
    a.state = event.aborted ? "stopped" : a.failed ? "error" : "done";
    a.update();
    a.refresh();
  });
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
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role === "toolResult") current()?.recordTool(message, ctx);
  });
}
