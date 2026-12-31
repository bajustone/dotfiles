import { execFile, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { log } from "./log.ts";

// The packaged Node adapter only has Pi's subset of core/activity.ts's wire format.
export type LeadState = "idle" | "working" | "waiting" | "done" | "error" | "stopped";
const terminalStates = ["complete", "failed", "partial", "paused", "stopped", "rejected"] as const;
const toolNames = ["edit", "write", "bash", "apply_patch"] as const;
type TerminalState = (typeof terminalStates)[number];
type ChildState = "active" | TerminalState;
type ToolName = (typeof toolNames)[number];
type Fleet = {
  rows: readonly { key: string; state: string }[];
  total: number;
  omitted: number;
  partial: boolean;
  recentComplete: boolean;
  running: readonly string[];
};
type Payload =
  | { kind: "lead"; state: Exclude<LeadState, "idle"> }
  | { kind: "child"; state: ChildState; ref: string }
  | { kind: "fleet"; state: "unknown" }
  | { kind: "fleet"; state: "reported" | "partial"; count: number; omitted: number }
  | { kind: "tools"; state: "held" | "released" }
  | { kind: "tool"; state: "returned" | "error"; tool: ToolName; ref: string; entry?: string };

type Observation = Payload & { at: number; session: string };
export const isTerminalState = (state: unknown): state is TerminalState => terminalStates.some(value => value === state);
const sessionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const entryId = /^[0-9a-f]{8,32}$/;
const batchSize = 64;
const identityLimit = 4096;

/** Best effort: only live observations from the verified pane, never a session scan. */
export class ActivityObserver {
  private readonly session: string;
  private readonly cwd: string;
  private closed = false;
  private pending: Observation[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private writing?: ChildProcess;
  private failing = false;
  private lastFleet?: string;
  private recentBaseline = false;
  private children = new Map<string, ChildState | "pending">();

  constructor(private ctx: Pick<ExtensionContext, "cwd" | "sessionManager">, private lastLead: LeadState,
    private readonly roster: string) {
    this.session = ctx.sessionManager.getSessionId();
    this.cwd = ctx.cwd;
  }

  lead(state: LeadState) {
    if (state === this.lastLead) return;
    this.lastLead = state;
    if (state !== "idle") this.record({ kind: "lead", state });
  }

  fleet(fleet: Fleet | undefined) {
    const state = !fleet ? "unknown" : fleet.omitted || fleet.partial ? "partial" : "reported";
    const key = state + "|" + fleet?.total + "|" + fleet?.omitted;
    if (key !== this.lastFleet) {
      this.lastFleet = key;
      if (!fleet || state === "unknown") this.record({ kind: "fleet", state: "unknown" });
      else this.record({ kind: "fleet", state, count: fleet.total, omitted: fleet.omitted });
    }
    if (!fleet) return;
    // Even when a long conversation's recent list is always clipped, we
    // can recognize a transition we actually saw on the same async run.
    // Never match these IDs to a live fleet key, even by display name.
    for (const key of fleet.running) {
      const ref = this.ref(key);
      if (this.children.has(ref) || this.children.size < identityLimit) this.children.set(ref, "pending");
    }
    for (const [key, state] of new Map(fleet.rows.map(row => [row.key, row.state]))) {
      if (state !== "active" && !isTerminalState(state)) continue;
      // The extension can reuse opaque fleet keys on reload.
      const ref = this.ref(state === "active" ? this.roster + ":" + key : key);
      const previous = this.children.get(ref);
      if (state === previous || (previous === undefined && this.children.size >= identityLimit)) continue;
      this.children.set(ref, state);
      if (state === "active" || this.recentBaseline || previous !== undefined) {
        this.record({ kind: "child", state, ref });
      }
    }
    // Until a complete recent list has been observed, an unseen terminal row
    // can just be an older result revealed by a refresh. Never infer an outcome
    // from a missing active row, an unavailable sample, or adapter teardown.
    if (fleet.recentComplete) this.recentBaseline = true;
  }

  tools(held: boolean) { this.record({ kind: "tools", state: held ? "held" : "released" }); }

  tool(message: { toolName: string; toolCallId: string; isError: boolean }) {
    const tool = toolNames.find(name => name === message.toolName);
    if (!tool || typeof message.toolCallId !== "string" || !message.toolCallId || !this.current()) return;
    // The leaf is evidence only if Pi has already appended this exact message.
    let entry: string | undefined;
    try {
      const leaf = this.ctx.sessionManager.getLeafEntry();
      if (leaf?.type === "message" && leaf.message === message && entryId.test(leaf.id)) entry = leaf.id;
    } catch { /* no entry linkage on this host */ }
    this.record({ kind: "tool", tool, state: message.isError ? "error" : "returned",
      ref: this.ref("tool:" + message.toolCallId), ...(entry ? { entry } : {}) });
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.pending = [];
    try { this.writing?.kill(); } catch { /* helper may have already exited */ }
  }

  private ref(key: string) { return createHash("sha256").update(this.session).update(key).digest("hex").slice(0, 16); }

  private current() {
    try {
      return !this.closed && sessionId.test(this.session) && this.ctx.cwd === this.cwd &&
        this.ctx.sessionManager.getSessionId() === this.session;
    } catch { return false; }
  }

  private record(row: Payload) {
    if (!this.current()) return;
    // Keep at most one batch queued behind the in-flight helper. No retries.
    if (this.pending.length >= batchSize) this.pending.shift();
    this.pending.push({ ...row, at: Date.now(), session: this.session });
    this.schedule();
  }

  private schedule() {
    if (this.writing || this.timer || !this.pending.length || !this.current()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.current()) { this.pending = []; return; }
      const batch = this.pending;
      this.pending = [];
      try {
        const child = this.writing = execFile(__dirname + "/run", ["history", "record"],
          { cwd: this.cwd, timeout: 2500, maxBuffer: 16 * 1024 }, error => {
            this.writing = undefined;
            if (error && !this.closed && !this.failing) log.write("history.failed");
            this.failing = !!error;
            this.schedule();
          });
        child.stdin?.on("error", () => { /* timeout, early exit or missing helper */ });
        child.stdin?.end(JSON.stringify(batch));
      } catch { /* history must never block or fail Pi */ }
    }, 25);
    this.timer.unref();
  }
}
