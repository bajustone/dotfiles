/** One visible Pi and independent live Pis parked in this task's private tmux session. */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { LeadState } from "./activity.ts";
import { log } from "./log.ts";

export type Tab = {
  id: string; paneId: string; name: string; state: "visible" | "parked" | "exited";
  draft: boolean; staged: number; sessionId?: string; sessionFile?: string; activity?: LeadState; children?: number;
};
export type TabSnapshot = { available: boolean; localId?: string; currentId?: string; tabs: readonly Tab[] };

const pairId = /^[0-9a-f]{32}$/;
const paneId = /^%\d+$/;
const homeId = /^\$\d+:@\d+$/;
const conversationId = /^[a-zA-Z0-9_-]{1,128}$/;
const nameChars = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
const invalidPath = /[\x00-\x1f\x7f]/;
const activity = new Set<string>(["idle", "working", "waiting", "done", "error", "stopped"]);
const limit = 16;
const unavailable: TabSnapshot = { available: false, tabs: [] };
const changed = "Pi tabs changed. Focus the visible Pi and try again.";
const unstarted = "The new Pi tab did not start. The visible conversation is unchanged.";
const denied = "sf-tabs-changed";
const key = {
  home: "@sf-tabs-home", owner: "@sf-tab-owner", name: "@sf-tab-name", file: "@sf-tab-file",
  conversation: "@sf-tab-conversation", draft: "@sf-tab-draft", staged: "@sf-tab-staged",
} as const;
const fields = [
  "pid", "session_id", "session_name", "window_id", "window_name", "window_active", "window_panes",
  "pane_id", "pane_pid", "pane_dead", "pane_active", "pane_start_path", "pane_width", "pane_height",
  "@sf-project", "@sf-task", "@sf-pair", "@sf-role", "@sf-state", "@sf-pid", "@sf-background", "@sf-children", "@sf-context",
  key.home, key.owner, key.name, key.file, key.conversation, key.draft, key.staged,
] as const;
type Pane = Record<typeof fields[number], string>;
type Target = { pane: Pane; tab: Tab };
type Group = { visible: Target; parked: Target[]; hidden: Pane[]; source: Pane };
type Launch = { pane: string; window: string; id: string };
const ref = (id: string) => id.slice(0, 8);
const number = (v: string) => /^\d+$/.test(v);
const encode = (value: string) => Buffer.from(value).toString("base64url");
const decode = (value: string) => Buffer.from(value, "base64url").toString("utf8");
const pathOK = (path: string) => isAbsolute(path) && !invalidPath.test(path);
const nameOf = (name: string) => name.replace(nameChars, " ").trim().slice(0, 80);
const paneHome = (p: Pane) => p.session_id + ":" + p.window_id;
const ownerOf = (p: Pane, pair: string) => {
  const [group, pid, id, extra] = p[key.owner].split(":");
  return group === pair && pid === p.pane_pid && pairId.test(id ?? "") && extra === undefined ? id : undefined;
};
const command = (...args: string[]) => args.map(arg => `"${arg.replace(/[\\"$]/g, "\\$&")}"`).join(" ");
const option = (pane: string, name: string, value: string) => command("set-option", "-p", "-t", pane, name, value);
const eq = (field: string, value: string) => "#{==:#{" + field + "}," + value + "}";
const all = (values: string[]) => values.reduceRight((rest, test) => "#{&&:" + test + "," + rest + "}", "1");
const guarded = (pane: string, checks: string[], body: string) =>
  ["if-shell", "-F", "-t", pane, all(checks), body, "display-message -p " + denied];
const identity = (p: Pane) => [
  eq("pid", p.pid), eq("session_id", p.session_id), eq("window_id", p.window_id), eq("pane_id", p.pane_id),
  eq("pane_pid", p.pane_pid), eq("pane_dead", p.pane_dead), eq(key.owner, p[key.owner]), eq("@sf-role", p["@sf-role"]),
];

function readSaved(path: string, dir: string, cwd: string, expected?: string) {
  if (!pathOK(path) || !path.endsWith(".jsonl")) throw new Error("Choose a saved conversation from this task.");
  try {
    const file = realpathSync(path);
    if (dirname(file) !== realpathSync(dir) || !pathOK(file) || !statSync(file).isFile()) throw Error();
    const fd = openSync(file, "r");
    try {
      if (!fstatSync(fd).isFile()) throw Error();
      const bytes = Buffer.alloc(8192);
      const read = bytes.subarray(0, readSync(fd, bytes));
      const end = read.indexOf(10);
      if (end === -1) throw Error();
      const header = JSON.parse(read.subarray(0, end).toString("utf8"));
      if (header.type !== "session" || typeof header.id !== "string" || !conversationId.test(header.id) ||
          (expected && header.id !== expected) || !pathOK(header.cwd) || realpathSync(header.cwd) !== cwd) throw Error();
      return { file, id: header.id as string };
    } finally { closeSync(fd); }
  } catch { throw new Error("That saved conversation is no longer available in this checkout."); }
}

/** Tab options follow the pane; prompt text and staged source never leave Pi. */
export class TabHost {
  private readonly pair = process.env.SOURCE_FIRST_PAIR ?? "";
  private readonly lead = process.env.SOURCE_FIRST_LEAD ?? "";
  private readonly pane = process.env.TMUX_PANE ?? "";
  private readonly park = "__sf_tabs_" + this.pair;
  private readonly cwd: string = "";
  private readonly socket: string = "";
  private readonly server: string = "";
  private readonly home: string = "";
  private readonly project: string = "";
  private readonly task: string = "";
  private readonly localId: string = "";
  private readonly sessionId: string;
  private readonly sessionFile: string;
  private readonly sessionDir: string;
  private readonly ctx: ExtensionContext;
  private readonly redraw: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private view = unavailable;
  private label?: string;
  private stopped = false;
  private busy = false;
  private launching?: Launch;
  private seen?: readonly Tab[];
  private leaving = false;

  constructor(ctx: ExtensionContext, redraw: () => void) {
    this.ctx = ctx;
    this.redraw = redraw;
    this.sessionId = ctx.sessionManager.getSessionId();
    this.sessionFile = ctx.sessionManager.getSessionFile() ?? "";
    this.sessionDir = ctx.sessionManager.getSessionDir();
    const tmux = (process.env.TMUX ?? "").match(/^(.+),(\d+),\d+$/);
    if (!tmux || !pathOK(tmux[1]) || !pairId.test(this.pair) || !paneId.test(this.pane)) return;
    try {
      this.socket = tmux[1];
      this.server = tmux[2];
      this.cwd = realpathSync(ctx.cwd);
      if (!pathOK(this.cwd) || !conversationId.test(this.sessionId) ||
          (this.sessionFile && !pathOK(this.sessionFile)) ||
          this.tmux("show-options", "-gqv", "@sf-tabs-version").trim() !== "1") return;
      const [local] = this.panes("display-message", "-p", "-t", this.pane);
      if (!local || local.pane_id !== this.pane || local.pane_pid !== String(process.pid) ||
          local.pane_dead !== "0" || local.pane_start_path !== this.cwd) return;
      const parked = local.session_name === this.park;
      this.home = parked ? local[key.home] : paneHome(local);
      if (!homeId.test(this.home) || (process.env.SOURCE_FIRST_TAB_HOME && process.env.SOURCE_FIRST_TAB_HOME !== this.home)) return;
      const anchor = this.panes("list-panes", "-t", this.home);
      const first = anchor[0];
      if (!first || !/^[A-Za-z0-9_-]+-[0-9a-f]{12}$/.test(first["@sf-project"]) ||
          !/^[a-z][a-z0-9_-]{0,31}$/.test(first["@sf-task"])) return;
      this.project = first["@sf-project"];
      this.task = first["@sf-task"];
      if (this.lead !== this.project + "/" + this.task || !this.taskPanes(anchor)) return;
      const existing = ownerOf(local, this.pair);
      const launchId = process.env.SOURCE_FIRST_TAB_ID ?? "";
      if (parked && (!this.parkedPane(local) || (existing ? local["@sf-role"] !== "PI-PARKED" :
          !!local[key.owner] || !!local["@sf-role"] || !pairId.test(launchId) || local.window_name !== "tab-" + launchId ||
          process.env.SOURCE_FIRST_TAB_HOME !== this.home))) return;
      if (!parked && local["@sf-role"] !== "PI") return;
      this.localId = existing ?? (pairId.test(launchId) ? launchId : randomBytes(16).toString("hex"));
      const savedName = (existing && nameOf(decode(local[key.name]))) ||
        nameOf(process.env.SOURCE_FIRST_TAB_NAME ?? "") || this.task;
      const updates = [
        option(this.pane, key.owner, this.pair + ":" + process.pid + ":" + this.localId),
        option(this.pane, key.name, encode(savedName)), option(this.pane, key.conversation, this.sessionId),
        option(this.pane, key.file, encode(this.sessionFile)), option(this.pane, key.draft, "0"), option(this.pane, key.staged, "0"),
        option(this.pane, "@sf-keeps", "1"),
        parked ? option(this.pane, "@sf-role", "PI-PARKED") : this.windowSession(this.sessionFile),
      ];
      this.runGuard(local, parked ? this.hiddenChecks() : this.taskChecks(), updates.join(" ; "));
      this.label = savedName;
      log.tab = ref(this.localId);
      this.update();
      this.remember();
      this.timer = setInterval(() => this.poll(), 1200);
      this.timer.unref();
    } catch { /* Outside a live paired task, leave the ordinary prompt alone. */ }
  }

  // A roster read can straddle a swap. Never substitute the task name for this tab.
  get localName() { return this.label; }
  get paired() { return !!this.localId; }
  snapshot(): TabSnapshot { return this.view; }
  list(): readonly Tab[] { return this.view.tabs; }
  current(): Tab | undefined { return this.view.tabs.find(tab => tab.id === this.view.currentId); }

  refresh() {
    if (this.stopped || !this.localId || this.busy) return;
    if (this.update()) this.redraw();
  }

  setDraft(draft: string | boolean) { this.flag(key.draft, draft ? "1" : "0", "draft", !!draft); }
  setStaged(staged: number) {
    if (Number.isSafeInteger(staged) && staged >= 0 && staged <= 8) this.flag(key.staged, String(staged), "staged", staged);
  }

  async newTab() { await this.mutate(() => this.start()); }

  async openSession(path: string, sessionId?: string) {
    await this.mutate(async () => {
      const saved = readSaved(path, this.sessionDir, this.cwd, sessionId);
      const group = this.active();
      const existing = [group.visible, ...group.parked].find(({ tab }) =>
        tab.sessionId === saved.id || tab.sessionFile === saved.file);
      if (existing) {
        if (existing.tab.state === "exited") throw new Error("Close the exited tab before reopening its conversation.");
        if (existing.tab.id !== this.localId) this.swap(group, existing);
      } else await this.start(saved);
    });
  }

  async rename(id: string, name: string) {
    await this.mutate(() => {
      const label = nameOf(name);
      if (!label) throw new Error("Give the Pi tab a name.");
      const group = this.active();
      if ([group.visible, ...group.parked].some(({ tab }) => tab.id !== id && tab.name.toLowerCase() === label.toLowerCase())) {
        throw new Error("A Pi tab already has that name.");
      }
      this.onTarget(group, this.target(group, id), target => option(target.pane.pane_id, key.name, encode(label)));
    });
  }

  async switchTo(id: string) {
    await this.mutate(() => {
      const group = this.active();
      if (id !== this.localId) this.swap(group, this.target(group, id));
    });
  }

  async close(id: string, expected = this.list().find(tab => tab.id === id)) {
    await this.mutate(() => {
      const group = this.active();
      const target = this.target(group, id);
      if (!expected || JSON.stringify(expected) !== JSON.stringify(target.tab)) throw new Error(changed);
      if (id === this.localId) {
        const fallback = group.parked.find(({ tab }) => tab.state === "parked");
        if (!fallback) throw new Error("The last live Pi stays in the task. Quit Pi normally to close it.");
        log.write("tab.closed", { ref: ref(id) }); // before tmux ends this process
        this.leaving = true;
        this.swap(group, fallback, "kill");
      } else {
        this.onTarget(group, target, item => command("kill-pane", "-t", item.pane.pane_id));
        log.write("tab.closed", { ref: ref(id) });
      }
    });
  }

  /** On native quit only, leave another conversation visible without killing Pi mid-shutdown. */
  prepareQuit() {
    if (!this.localId || this.stopped) return;
    if (this.launching) this.cancelLaunch(this.launching);
    try {
      const group = this.group();
      const local = this.target(group, this.localId);
      if (local.pane.pane_id !== this.pane || local.pane.pane_pid !== String(process.pid) || local.pane.pane_dead !== "0") return;
      if (local.tab.state === "parked") this.runGuard(local.pane, this.hiddenChecks(), option(this.pane, "remain-on-exit", "off"));
      else {
        const fallback = group.parked.find(({ tab }) => tab.state === "parked");
        if (fallback) this.swap(group, fallback, "quit");
        else for (const exited of group.parked) {
          this.withVisible(group, command(...guarded(exited.pane.pane_id, [...identity(exited.pane), ...this.hiddenChecks(),
            eq("pane_dead", "1")], command("kill-pane", "-t", exited.pane.pane_id))), [], false);
        }
      }
    } catch { /* Never block Pi's shutdown on a moved pane or disconnected server. */ }
  }

  dispose() {
    this.stopped = true;
    clearInterval(this.timer);
    this.view = unavailable;
  }

  private tmux(...args: string[]) {
    return execFileSync("tmux", ["-N", "-u", "-S", this.socket, ...args], {
      encoding: "utf8", timeout: 1000, maxBuffer: 256 * 1024, stdio: ["ignore", "pipe", "ignore"],
    });
  }

  private panes(...args: string[]) {
    const fmt = fields.map(field => "#{" + field + "}").join("\t");
    const format = args[0] === "display-message" ? [fmt] : ["-F", fmt];
    return this.tmux(...args, ...format).replace(/\n$/, "").split("\n").map(line => {
      const values = line.split("\t");
      if (values.length !== fields.length) throw new Error(changed);
      const p = Object.fromEntries(fields.map((key, index) => [key, values[index]])) as Pane;
      if (p.pid !== this.server || !homeId.test(paneHome(p)) || !paneId.test(p.pane_id) || !number(p.pane_pid) ||
          !/^[01]$/.test(p.pane_dead) || !number(p.pane_width) || !number(p.pane_height) || !number(p.window_panes) ||
          !/^(PI|PI-PARKED|SOURCE)?$/.test(p["@sf-role"]) || !/^[a-f0-9:]*$/.test(p[key.owner]) ||
          !/^[a-zA-Z0-9_-]*$/.test(p[key.file]) || !/^[a-zA-Z0-9_-]*$/.test(p[key.conversation])) throw new Error(changed);
      return p;
    });
  }

  private hidden() {
    let panes: Pane[];
    try { panes = this.panes("list-panes", "-s", "-t", "=" + this.park + ":"); }
    catch (error) {
      if ((error as { status?: number }).status === 1) return [];
      throw error;
    }
    if (panes.length >= limit || !panes.every(p => this.parkedPane(p) && (p[key.owner]
      ? !!ownerOf(p, this.pair) && p["@sf-role"] === "PI-PARKED" : !p["@sf-role"]))) throw new Error(changed);
    return panes;
  }

  private taskPanes(panes: Pane[]) {
    const source = panes.filter(p => p["@sf-role"] === "SOURCE");
    const lead = panes.filter(p => p["@sf-role"] === "PI");
    // An exited editor retained by remain-on-exit still anchors the pair. Its PID and
    // dead flag are rechecked before each mutation. Delivery still needs a live editor.
    return source.length === 1 && lead.length === 1 &&
      source[0].pane_start_path === this.cwd && lead[0].pane_start_path === this.cwd &&
      panes.every(p => paneHome(p) === this.home && p.session_name === this.project && p["@sf-project"] === this.project &&
        p["@sf-task"] === this.task && p["@sf-pair"] === this.pair && p["@sf-role"] !== "PI-PARKED") &&
      { source: source[0], lead: lead[0] };
  }

  private parkedPane(p: Pane) {
    return p.session_name === this.park && p[key.home] === this.home && p.window_panes === "1" &&
      !p["@sf-project"] && !p["@sf-task"] && p.pane_start_path === this.cwd;
  }

  private member(pane: Pane, visible: boolean): Target | undefined {
    const id = ownerOf(pane, this.pair);
    if (!id || pane["@sf-role"] !== (visible ? "PI" : "PI-PARKED")) return;
    const file = decode(pane[key.file]);
    const tab: Tab = {
      id, paneId: pane.pane_id, name: nameOf(decode(pane[key.name])) || this.task,
      state: pane.pane_dead === "1" ? "exited" : visible ? "visible" : "parked",
      draft: pane[key.draft] === "1", staged: /^[0-8]$/.test(pane[key.staged]) ? Number(pane[key.staged]) : 0,
      sessionId: conversationId.test(pane[key.conversation]) ? pane[key.conversation] : undefined,
      sessionFile: pathOK(file) ? file : undefined,
      children: pane["@sf-pid"] === pane.pane_pid && /^(0|[1-9]\d{0,3})$/.test(pane["@sf-children"]) ? Number(pane["@sf-children"]) : undefined,
      activity: pane["@sf-pid"] === pane.pane_pid && activity.has(pane["@sf-state"]) ? pane["@sf-state"] as LeadState : undefined,
    };
    return { pane, tab };
  }

  private group(): Group {
    const pair = this.taskPanes(this.panes("list-panes", "-t", this.home));
    const visible = pair && this.member(pair.lead, true);
    if (!pair || !visible) throw new Error(changed);
    const hidden = this.hidden();
    const parked = hidden.flatMap(p => {
      const member = this.member(p, false);
      return member ? [member] : [];
    });
    const tabs = [visible, ...parked];
    if (new Set(tabs.map(item => item.tab.id)).size !== tabs.length) throw new Error(changed);
    return { visible, parked, hidden, source: pair.source };
  }

  private poll() {
    if (this.stopped || this.busy) return;
    if (this.view.available && this.view.currentId !== this.localId) {
      // An undisplayed prompt need not reread the whole roster until it returns to the task.
      try {
        const [local] = this.panes("display-message", "-p", "-t", this.pane);
        if (this.parkedPane(local) && ownerOf(local, this.pair) === this.localId && local["@sf-role"] === "PI-PARKED") return;
      } catch { /* Refresh the unavailable view below. */ }
    }
    this.refresh();
  }

  private update() {
    let next = unavailable;
    try {
      const group = this.group();
      const members = [group.visible, ...group.parked];
      if (members.some(({ tab, pane }) => tab.id === this.localId && pane.pane_id === this.pane && pane.pane_pid === String(process.pid))) {
        // Pane identifiers keep the order stable when the visible/parked positions trade places.
        const tabs = members.map(item => item.tab).sort((a, b) => Number(a.paneId.slice(1)) - Number(b.paneId.slice(1)));
        this.label = tabs.find(tab => tab.id === this.localId)!.name;
        next = { available: true, localId: this.localId, currentId: group.visible.tab.id, tabs };
        // Publish a fixed urgency label only. Never replace the state used for lead control.
        if (group.visible.tab.id === this.localId) {
          const background = ["waiting", "error", "working"].find(state =>
            group.parked.some(({ tab }) => tab.state === "parked" && (tab.activity === state || (state === "working" && tab.children)))) ?? "";
          if (background !== group.visible.pane["@sf-background"]) {
            this.runGuard(group.visible.pane, this.taskChecks(), option(this.pane, "@sf-background", background));
          }
        }
      }
    } catch { /* Stale or outside Source First. */ }
    if (JSON.stringify(this.view) === JSON.stringify(next)) return false;
    this.report(this.view, next);
    this.view = next;
    return true;
  }

  private report(before: TabSnapshot, now: TabSnapshot) {
    if (this.leaving) return;
    if (before.available !== now.available) {
      if (before.available) log.write("tab.lost");
      else if (this.seen) log.write("tab.restored");
    }
    if (!now.available) return;
    // Compare with the last list that could be read, so nothing is missed in between.
    for (const old of this.seen ?? []) {
      const tab = now.tabs.find(({ id }) => id === old.id);
      if (!tab) log.write("tab.gone", { ref: ref(old.id) });
      else if (tab.state === "exited" && old.state !== "exited") log.write("tab.exited", { ref: ref(old.id) });
    }
    this.seen = now.tabs;
  }

  private taskChecks() {
    return [eq("session_name", this.project), eq("@sf-project", this.project), eq("@sf-task", this.task), eq("@sf-pair", this.pair)];
  }

  private hiddenChecks() {
    return [eq("session_name", this.park), eq(key.home, this.home), eq("window_panes", "1"), eq("@sf-project", ""), eq("@sf-task", "")];
  }

  private tabChecks(target: Target) {
    const { pane } = target;
    return [key.draft, key.staged, key.conversation, key.file, key.name, "@sf-state", "@sf-pid", "@sf-children"].map(field => {
      const value = pane[field as keyof Pane];
      if (!(field === "@sf-children" ? /^(?:\?|\d{0,4})$/ : /^[a-zA-Z0-9_-]*$/).test(value)) throw new Error(changed);
      return eq(field, value);
    });
  }

  private runGuard(p: Pane, checks: string[], body: string) {
    const result = this.tmux(...guarded(p.pane_id, [...identity(p), ...checks], body)).trim();
    if (result === denied) throw new Error(changed);
    return result;
  }

  private active() {
    if (this.stopped || !this.localId || this.ctx.sessionManager.getSessionId() !== this.sessionId) throw new Error(changed);
    const group = this.group();
    const p = group.visible.pane;
    if (group.visible.tab.id !== this.localId || p.pane_id !== this.pane || p.pane_pid !== String(process.pid) ||
        p.pane_active !== "1" || p.window_active !== "1" || p.pane_dead !== "0") throw new Error(changed);
    return group;
  }

  private target(group: Group, id: string) {
    const result = [group.visible, ...group.parked].find(item => item.tab.id === id);
    if (!result) throw new Error(changed);
    return result;
  }

  private withVisible(group: Group, body: string, extra: string[] = [], focused = true) {
    const checks = [...this.taskChecks(), ...(focused ? [eq("pane_active", "1"), eq("window_active", "1")] : []),
      eq("window_panes", group.visible.pane.window_panes), ...extra];
    const source = group.source;
    return this.runGuard(group.visible.pane, checks,
      command(...guarded(source.pane_id, [...identity(source), ...this.taskChecks()], body)));
  }

  private onTarget(group: Group, target: Target, body: (target: Target) => string) {
    const checks = this.tabChecks(target);
    if (target.tab.id === this.localId) this.withVisible(group, body(target), checks);
    else this.withVisible(group, command(...guarded(target.pane.pane_id,
      [...identity(target.pane), ...this.hiddenChecks(), ...checks], body(target))));
  }

  private windowSession(file: string) {
    return file ? command("set-option", "-w", "-t", this.home, "@sf-session", file)
      : command("set-option", "-wu", "-t", this.home, "@sf-session");
  }

  private swap(group: Group, next: Target, retiring?: "kill" | "quit") {
    if (next.tab.state !== "parked") throw new Error("That Pi tab is no longer running.");
    const from = this.pane, to = next.pane.pane_id;
    const body = [command("swap-pane", "-dZ", "-s", to, "-t", from),
      option(from, "@sf-role", "PI-PARKED"), option(to, "@sf-role", "PI"),
      option(to, "@sf-background", ""), option(from, "@sf-window", next.pane.window_id), option(to, "@sf-window", group.visible.pane.window_id),
      this.windowSession(next.tab.sessionFile ?? "")];
    if (retiring === "kill") body.push(command("kill-pane", "-t", from));
    if (retiring === "quit") body.push(option(from, "remain-on-exit", "off"));
    this.withVisible(group, command(...guarded(to, [...identity(next.pane), ...this.hiddenChecks(),
      eq(key.file, next.pane[key.file]), eq(key.conversation, next.pane[key.conversation])], body.join(" ; "))),
      retiring === "kill" ? this.tabChecks(group.visible) : [], retiring !== "quit");
    log.write("tab.switched", { ref: ref(next.tab.id) });
  }

  private flag<K extends "draft" | "staged">(optionName: string, value: string, field: K, flag: Tab[K]) {
    const own = this.view.tabs.find(tab => tab.id === this.localId);
    if (!own || own[field] === flag || this.stopped || this.ctx.sessionManager.getSessionId() !== this.sessionId) return;
    try {
      const [pane] = this.panes("display-message", "-p", "-t", this.pane);
      if (pane.pane_pid !== String(process.pid) || ownerOf(pane, this.pair) !== this.localId || pane.pane_dead !== "0") return;
      const checks = this.parkedPane(pane) ? this.hiddenChecks() : paneHome(pane) === this.home ? this.taskChecks() : undefined;
      if (!checks) return;
      this.runGuard(pane, checks, option(this.pane, optionName, value));
      this.view = { ...this.view, tabs: this.view.tabs.map(tab => tab.id === own.id ? { ...tab, [field]: flag } : tab) };
    } catch { /* A concurrent move is reconciled on the next redraw or poll. */ }
  }

  private async mutate(action: () => void | Promise<void>) {
    if (this.busy) throw new Error("A Pi tab change is already in progress.");
    this.busy = true;
    try { await action(); }
    catch (error) {
      if (error instanceof Error && !("status" in error) && !("code" in error)) {
        if (error.message !== unstarted) log.write("tab.refused");
        throw error;
      }
      log.write("tab.tmux_failed");
      throw new Error(changed);
    } finally {
      this.busy = false;
      this.refresh();
      this.remember();
    }
  }

  /** Have the launcher note which conversations are open, for the next time this project opens. */
  private remember() {
    try { this.tmux("sf-remember"); } catch { /* A server from before this command. Closing the session still notes them. */ }
  }

  private launchArgs(saved?: { file: string; id: string }) {
    const cli = process.argv[1];
    if (!cli || !pathOK(cli) || !statSync(cli).isFile() || !pathOK(process.execPath) || !pathOK(this.sessionDir)) {
      throw new Error("Pi tabs need the installed Source First launcher.");
    }
    // A standalone Pi names its built-in script. Passed on, that would be read as a message to send.
    const args = [process.execPath, ...(cli.startsWith("/$bunfs/") ? [] : [cli]), "--session-dir", this.sessionDir];
    if (saved) args.push("--session", saved.file);
    else args.push("--name", this.lead);
    // Do not carry positional text, prompt files, modes, extensions, or session-selection flags from argv.
    const argv = process.argv.slice(2);
    const theme = argv.slice(0, argv.includes("--") ? argv.indexOf("--") : argv.length)
      .find((arg, index) => argv[index - 1] === "--theme" && pathOK(arg) && basename(arg) === "source-first-mocha.json");
    if (theme) args.push("--theme", theme, "--use-theme", "source-first-mocha");
    const profile = join(dirname(fileURLToPath(import.meta.url)), "profile.ts");
    args.push("--extension", profile);
    return args;
  }

  private async start(saved?: { file: string; id: string }) {
    const group = this.active();
    if (group.hidden.length + 1 >= limit) throw new Error("Close a Pi tab before opening another.");
    const id = randomBytes(16).toString("hex");
    const prefix = saved ? "resumed-" : "chat-";
    const names = new Set([group.visible, ...group.parked].map(({ tab }) => tab.name.toLowerCase()));
    let index = group.hidden.length + 2;
    while (names.has(prefix + index)) index++;
    const name = prefix + index;
    const window = "tab-" + id;
    const env = ["PATH", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_MANAGED_INSTALL_ROOT", "npm_config_offline"]
      .flatMap(key => process.env[key] === undefined ? [] : [key + "=" + process.env[key]]);
    const create = group.hidden.length ? ["new-window", "-d", "-t", group.hidden[0].session_id + ":"] :
      ["new-session", "-d", "-s", this.park, "-x", group.visible.pane.pane_width, "-y", group.visible.pane.pane_height];
    const launch = command(...create, "-P", "-F", "#{pane_id}", "-n", window, "-c", this.cwd.replaceAll("#", "##"),
      "/usr/bin/env", "-u", "PI_SESSION_FILE", "-u", "PI_SESSION_ID", "-u", "PI_INTERCOM_SESSION_ID", ...env,
      "SOURCE_FIRST_PAIR=" + this.pair, "SOURCE_FIRST_LEAD=" + this.lead, "SOURCE_FIRST_TAB_HOME=" + this.home,
      "SOURCE_FIRST_TAB_ID=" + id, "SOURCE_FIRST_TAB_NAME=" + name, ...this.launchArgs(saved));
    const body = group.hidden.length ? command(...guarded(group.hidden[0].pane_id,
      [...identity(group.hidden[0]), ...this.hiddenChecks()], launch)) :
      launch + " ; " + command("set-option", "-t", "=" + this.park + ":", key.home, this.home);
    const pane = this.withVisible(group, body);
    if (!paneId.test(pane)) throw new Error(changed);
    this.launching = { pane, window, id };
    try {
      const deadline = Date.now() + 7000;
      while (!this.stopped && Date.now() < deadline) {
        const current = this.active();
        const found = current.hidden.find(p => p.pane_id === pane && p.window_name === window);
        if (!found || found.pane_dead === "1") break;
        const ready = current.parked.find(tab => tab.tab.id === id && tab.tab.paneId === pane);
        // Registration precedes the editor and its listener. Swapping before the
        // listener is bound can expose an unpaired prompt during the first render.
        const endpoint = ready?.pane["@sf-context"];
        if (ready && endpoint && endpoint.startsWith(this.pair + ":" + ready.pane.pane_pid + ":") &&
            /^[0-9a-f]{32}:\d+:[a-zA-Z0-9]{6}$/.test(endpoint)) {
          if (!ready.tab.sessionId || (saved && ready.tab.sessionId !== saved.id)) break;
          log.write("tab.opened", { ref: ref(id) });
          this.swap(current, ready);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      log.write("tab.open_failed", { ref: ref(id) });
      throw new Error(unstarted);
    } catch (error) {
      this.cancelLaunch({ pane, window, id });
      throw error;
    } finally {
      this.launching = undefined;
    }
  }

  private cancelLaunch({ pane, window, id }: Launch) {
    try {
      const p = this.hidden().find(item => item.pane_id === pane && item.window_name === window);
      if (p && (!p[key.owner] || ownerOf(p, this.pair) === id)) {
        this.runGuard(p, [...this.hiddenChecks(), eq("window_name", window)], command("kill-pane", "-t", pane));
      }
    } catch { /* Never clean up a pane that changed identity or left its launch window. */ }
  }
}
