/** One same-user socket per lead for staging source and reading agent status. */
import type { Agents } from "./agents.ts";
import type { ContextRequest as Request, ContextReply } from "./protocol.ts";
import type { Place } from "./places.ts";
import type { Engine } from "./engine.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { basename } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { log, validOp } from "./log.ts";
import { binding, sides as justify, tail, type View } from "./modal.ts";

type Item = { name: string; label: string; body: string; sample?: string; plan?: string };

// Sent with a plan, and shown in the preview like the rest.
const rules = {
  step: (handoff: string) => "Do only this step, then stop. Report with plan_update, handoff " + handoff
    + ": done with what the “Done when” check showed, too_big with smaller steps to take instead, or blocked with what you need.",
  plan: "This is the current plan, to discuss. Do not start a step until you are asked to. Propose new or smaller steps with plan_propose.",
};
const unprintable = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

// What a patch compares. The line numbers in its label belong to the right-hand side.
const sides: Record<string, string> = {
  all: "HEAD → disk", staged: "HEAD → index", work: "index → disk", draft: "disk → unsaved draft",
  asked: "before your message → now", review: "review checkpoint → now",
};

// Delimit literal text even when it contains Markdown fences.
function quoted(text: unknown, language = "") {
  if (typeof text !== "string" || Buffer.byteLength(text) > 32768 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) throw Error();
  const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), m => m[0].length + 1)));
  const sample = text.replace(/[\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
  return { block: [fence + language, text, fence].join("\n"), sample: sample || "(blank)" };
}

function planFor(r: Request): Item {
  const { name, step, handoff } = r;
  if (typeof name !== "string" || !name.trim() || name.length > 512 || unprintable.test(name) ||
      step !== undefined && (typeof step !== "string" || !/^\d[\d.]{0,31}$/.test(step) ||
        typeof handoff !== "string" || !/^[0-9a-f]{8}$/.test(handoff))) throw Error();
  const { block, sample } = quoted(r.text);
  return { name, label: name, sample, plan: step === undefined ? "plan" : "step " + step,
    body: [(step === undefined ? "Plan: " : "Plan step: ") + name, step === undefined ? rules.plan : rules.step(handoff!), block].join("\n") };
}

function itemFor(r: Request): Item {
  if (r.kind === "plan") return planFor(r);
  if (typeof r.path !== "string" || r.path.length > 1024 || unprintable.test(r.path) ||
      r.path.split("/").some(p => ["", ".", "..", ".git"].includes(p))) throw Error();
  let label = r.path;
  if (r.kind !== "path") {
    const { first, last } = r;
    if (!first || !last || !Number.isSafeInteger(first) || !Number.isSafeInteger(last)
        || first < 1 || last < first) throw Error();
    label += ":" + first + (first === last ? "" : "–" + last);
  }
  const name = label;
  if (r.kind === "patch") {
    if (typeof r.side !== "string" || !Object.hasOwn(sides, r.side)) throw Error();
    label += " (" + sides[r.side] + (r.clipped ? ", patch cut short" : "") + ")";
  } else if (r.modified) label += r.kind === "code" ? " (unsaved)" : " (disk only; buffer modified)";
  if (r.kind === "path" || r.kind === "location") return { name, label, body: "Reference: " + label };
  if (r.kind !== "code" && r.kind !== "patch") throw Error();
  const { block, sample } = quoted(r.text, r.kind === "patch" ? "diff" : "");
  return { name, label, body: (r.kind === "patch" ? "Patch: " : "Snapshot: ") + label + "\n" + block, sample };
}

export class Tray {
  private items: Item[] = [];
  private selected = 0;
  open = false;
  generation = 0;
  get count() { return this.items.length; }
  clear() { this.generation++; this.items = []; this.open = false; this.selected = 0; }

  /** For after a restart. The plan has its own file, and discarding it must leave no copy here. */
  save() { return this.items.filter(i => i.plan === undefined); }
  load(items: unknown) {
    if (!Array.isArray(items) || this.count) return;
    for (const i of items) if ([i?.name, i?.label, i?.body, i?.sample ?? ""].every(v => typeof v === "string")) this.append(i);
  }

  append(item: Item) {
    if (this.items.some(i => i.body === item.body)) return "Already staged";
    // A step that you changed and staged again takes the place of its older text.
    const old = item.plan === undefined ? -1 : this.items.findIndex(i => i.plan === item.plan);
    const items = old < 0 ? [...this.items, item] : this.items.with(old, item);
    if (items.length > 8 || Buffer.byteLength(this.payload("", items)) > 65536) return undefined;
    this.items = items;
    return old < 0 ? "Staged " + this.count : "Replaced the staged " + item.plan;
  }

  payload(text: string, items = this.items) {
    if (!items.length) return text;
    return [text, "[Source context]", ...items.map(i => i.body)].filter(Boolean).join("\n\n");
  }

  /** Inside the draft, newest last. Keep the name and any safety marks at its end. */
  rows(ctx: ExtensionContext, width: number, limit: number) {
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    const hidden = this.count > limit ? this.count - limit + Number(limit > 1) : 0;
    const count = this.count + " staged · F6";
    const rows = hidden && limit > 1 ? [fg("muted", "… " + hidden + " more")] : [];
    for (const item of this.items.slice(hidden)) {
      // Never trade a filename or a disk/draft warning for the item count.
      const short = item.plan ? item.label : item.label.slice(item.name.lastIndexOf("/") + 1);
      if (!rows.length && visibleWidth(short) + count.length + 7 > width) rows.push("");
      const room = Math.max(1, width - 6 - (rows.length ? 0 : count.length + 1));
      const kind = item.plan ? fg("accent", item.plan === "plan" ? "PLAN" : "STEP") : item.sample ? fg("accent", "CODE") : fg("toolTitle", "PATH");
      const name = visibleWidth(item.label) <= room ? item.label : item.plan ? truncateToWidth(short, room, "…") : short;
      if (visibleWidth(name) <= room) rows.push(kind + "  " + fg("text", name));
      else {
        rows.push(kind + "  " + fg("text", tail(item.name, room)));
        const note = item.label.slice(item.name.length).trim();
        if (note) rows.push(...wrapTextWithAnsi(note, room).map(line => "      " + fg("muted", line)));
      }
    }
    return rows.map((row, i) => justify(row, i ? "" : fg("muted", count), width));
  }

  view(ctx: ExtensionContext): View {
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    return {
      title: "Staged source", about: this.count + (this.count === 1 ? " item" : " items"),
      rows: this.items.map(item => ({
        path: !item.plan, title: item.label, detail: item.sample ?? "Reference only · no file contents",
        status: item.plan ? item.plan.split(" ")[0] : item.sample ? "code" : "path", color: item.sample ? "accent" : "toolTitle",
      })),
      selected: this.selected, pick: index => { this.selected = index; },
      hint: fg("muted", "Goes with your next message"), keys: [binding(ctx.ui.theme, "↑ ↓ move"), binding(ctx.ui.theme, "d remove")],
    };
  }

  input(data: string) {
    if (!this.open) {
      if (!this.count || !matchesKey(data, "f6")) return false;
      this.open = true;
      this.selected = this.count - 1;
    } else if (matchesKey(data, "escape") || matchesKey(data, "f6")) this.open = false;
    else if (data === "j" || matchesKey(data, "down")) this.selected = Math.min(this.count - 1, this.selected + 1);
    else if (data === "k" || matchesKey(data, "up")) this.selected = Math.max(0, this.selected - 1);
    else if (data === "d") {
      this.items.splice(this.selected, 1);
      this.selected = Math.max(0, Math.min(this.selected, this.count - 1));
      if (!this.count) this.open = false;
    }
    return true;
  }
}

function tmux(...args: string[]) {
  return execFileSync("tmux", args, { encoding: "utf8", timeout: 750, stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
}

export function listen(ctx: ExtensionContext, tray: Tray, available: () => boolean, redraw: () => void, agents: Agents,
                       places: () => Place[], engine: Engine) {
  const { SOURCE_FIRST_PAIR: pair, TMUX_PANE: pane } = process.env;
  if (!pair || !/^[0-9a-f]{32}$/.test(pair) || !pane || !/^%\d+$/.test(pane)) return;
  const id = ctx.sessionManager.getSessionId();
  const cwd = realpathSync(ctx.cwd);
  const dir = mkdtempSync("/tmp/sf-ctx-"); // mode 0700; short enough for Darwin sockaddr_un
  const token = pair + ":" + process.pid + ":" + dir.slice(-6);
  const sockets = new Set<Socket>();
  let active = true;

  async function receive(r: Request, accepted: () => void): Promise<ContextReply> {
    if (!active || r.token !== token || r.target !== pane || r.cwd !== cwd ||
        !/^%\d+$/.test(r.source) || ctx.sessionManager.getSessionId() !== id) throw Error();
    // Recheck both live pane identities at delivery, independent of layout or focus.
    const fmt = "#{session_name}|#{window_id}|#{@sf-project}|#{@sf-task}|#{pane_id}|#{pane_pid}|#{pane_dead}|#{@sf-role}|#{@sf-context}";
    const panes = tmux("list-panes", "-t", pane!, "-F", fmt).split("\n");
    const prefix = [r.project, r.window, r.project, r.task].join("|") + "|";
    if (!panes.includes(prefix + [pane, process.pid, 0, "PI", token].join("|")) ||
        !panes.includes(prefix + [r.source, r.pid, 0, "SOURCE", ""].join("|"))) throw Error();
    accepted();
    if (r.kind === "places") return { ok: true, lines: places() };
    if (r.kind === "inspect") return { ok: true, lines: await agents.snapshot(r.version === 1) };
    if (r.kind === "hold" || r.kind === "release") {
      if (r.version !== 1 || !available()) return { ok: false, message: "Close the Pi pop-up or preview first" };
      const message = agents.setHold(r.kind === "hold", r.ticket);
      return message ? { ok: false, message } : { ok: true, message: agents.held ? "Lead tools held" : "Lead tools released", session: id.slice(-8) };
    }
    if (r.kind === "engine") return { ok: true, lines: engine.choices() };
    if (!available() || tray.open) return { ok: false, message: "Close the Pi pop-up or preview first" };
    if (r.kind === "model" || r.kind === "effort") {
      const result = await engine.apply(r.kind, r);
      redraw();
      return result.ok ? { ok: true, message: result.message, session: id.slice(-8) } : { ok: false, message: result.message };
    }
    const message = tray.append(itemFor(r));
    if (!message) return { ok: false, message: "Context full (8 items or 64 KiB); F6 to remove" };
    redraw();
    return { ok: true, message, session: id.slice(-8) };
  }

  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setTimeout(2000, () => socket.destroy());
    let frame = "";
    socket.setEncoding("utf8");
    socket.on("data", async chunk => {
      frame += chunk;
      if (frame.length > 128 * 1024) return socket.destroy();
      if (!frame.includes("\n")) return;
      socket.pause();
      let reply: ContextReply, r: Partial<Request> | undefined;
      const began = performance.now();
      socket.setTimeout(3500);
      try {
        r = JSON.parse(frame) as Request;
        // Neovim asks for the agents every two seconds; only its own log has the failures of that.
        const said = (code: string, more = {}) => { if (r!.kind !== "inspect") log.write(code, { op: validOp(r!.op), kind: r!.kind, ...more }); };
        reply = await receive(r as Request, () => said("bridge.received"));
        said(reply.ok ? "bridge.answered" : "bridge.declined", { ms: performance.now() - began });
      } catch {
        reply = { ok: false, message: "Invalid snapshot or changed workspace; check the paired lead" };
        // --diagnose sends an empty request to see whether Pi still answers.
        if (r?.token) log.write("bridge.invalid", { op: validOp(r.op) });
      }
      socket.end(JSON.stringify(reply) + "\n");
    });
  });
  const stop = () => {
    if (!active) return;
    active = false;
    agents.stopActivity();
    try {
      tmux("if-shell", "-F", "-t", pane, "#{==:#{@sf-context}," + token + "}",
        "set-option -pu -t " + pane + " @sf-context");
    } catch { /* pane already gone */ }
    for (const socket of sockets) socket.destroy();
    return new Promise<void>(resolve => server.close(() => {
      try { rmdirSync(dir); } catch { /* never recursively remove */ }
      resolve();
    }));
  };
  const failed = () => {
    if (active) {
      log.write("link.failed");
      ctx.ui.notify("Source link unavailable; prompt editing still works.", "warning");
    }
    stop();
  };
  server.on("error", failed);
  server.listen(dir + "/lead.sock", () => {
    if (!active) return;
    try {
      const [pid, role, win] = tmux("display-message", "-p", "-t", pane, "#{pane_pid}:#{@sf-role}:#{window_id}").split(":");
      if (pid !== String(process.pid) || !["PI", "PI-PARKED"].includes(role) || !/^@\d+$/.test(win)) return failed();
      tmux("set-option", "-p", "-t", pane, "@sf-adapter", basename(__dirname));
      tmux("set-option", "-p", "-t", pane, "@sf-context", token);
      // Reopening this task's Pi returns to this conversation, wherever its file is.
      const file = ctx.sessionManager.getSessionFile();
      if (file && role === "PI") tmux("set-option", "-w", "-t", pane, "@sf-session", file);
      // Only fixed state labels, a public count and pane identity cross into tmux.
      // Nothing here prints terminal output, rings a bell or moves focus.
      let previous = "";
      agents.connect((state, total, shell) => {
        const count = total === undefined ? "?" : String(total);
        const key = state + "|" + count + "|" + shell;
        if (!active || key === previous) return;
        const values = {
          "@sf-state": state, "@sf-children": count, "@sf-pid": String(process.pid),
          "@sf-shell": shell ? "1" : "0",
          "@sf-owner": token,
        };
        const guard = "#{&&:#{==:#{pane_pid}," + process.pid + "},#{==:#{@sf-context}," + token + "}}";
        const command = Object.entries(values).map(([name, value]) =>
          "set-option -p -t " + pane + " " + name + " '" + value + "'").join(" ; ") +
          // A Pi tab may have moved to a different window since registration.
          " ; set-option -pF -t " + pane + " @sf-window '#{window_id}'";
        try {
          tmux("if-shell", "-F", "-t", pane, guard, command);
          previous = key;
        } catch { /* a disconnected server must never interfere with Pi */ }
      });
      agents.startActivity();
      log.write("link.ready");
    } catch { failed(); }
  });
  return stop;
}
