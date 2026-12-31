/**
 * How far a plan step is, for the plan in Neovim. Neovim makes one small record for each step it hands over,
 * and only an existing record is filled in here: once the plan is discarded there is nothing left to write to.
 * The clock is kept by events, so it does not depend on what the model remembers to report.
 */
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { folder } from "./keep.ts";
import { elapsed } from "./look.ts";

type Status = "working" | "done" | "blocked" | "too_big" | "stopped" | "unreported";
type Step = {
  version: 1; step: string; digest: string; // from Neovim: which step, and the text that was handed over
  status?: Status; note?: string; session?: string; pid?: number;
  at?: number; // when it last changed
  since?: number; // while the clock runs
  spent?: number; // ms, before that
};

const HANDED = /^Plan step: [^\n]+\n[^\n]*\bhandoff ([0-9a-f]{8})\b/gm;
const unprintable = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const GONE = "This plan was discarded, so nothing was recorded. Give the result in your reply.";

class Clock {
  private readonly dir: string;
  private readonly session: string;
  private readonly open = new Set<string>();
  private readonly closed = new Map<string, number>();
  private busy = false;
  private began = Date.now(); // this run
  private idle = Date.now(); // since nothing works here, agents included
  private aborted = false;
  private answered = true;
  private timer?: ReturnType<typeof setInterval>;
  private known = 0;

  constructor(dir: string, session: string, private count: () => number | undefined) {
    this.dir = join(dir, "plan-steps");
    this.session = session;
    // A Pi that was killed could not stop its clock. What came after its last report is not known.
    let names: string[] = [];
    try { names = readdirSync(this.dir); } catch { /* no plan */ }
    for (const id of names.flatMap(name => /^([0-9a-f]{8})\.json$/.exec(name)?.[1] ?? [])) {
      const step = this.read(id);
      if (step?.session === session && step.since !== undefined) this.stop(id, "stopped", step.at);
    }
  }

  /** Active agents. A moment without an answer does not mean that they are done. */
  private children() { return this.known = this.count() ?? this.known; }

  private read(id: string): Step | undefined {
    try {
      const step = JSON.parse(readFileSync(join(this.dir, id + ".json"), "utf8")) as Step;
      return step?.version === 1 && typeof step.step === "string" ? step : undefined;
    } catch { return; }
  }

  private write(id: string, step: Step) {
    const file = join(this.dir, id + ".json");
    try {
      writeFileSync(file + ".new", JSON.stringify(step), { mode: 0o600 });
      renameSync(file + ".new", file);
      return true;
    } catch { return false; } // never hold up Pi
  }

  private stop(id: string, status: Status, now = Date.now()) {
    this.open.delete(id);
    const step = this.read(id);
    if (!step || step.since === undefined) return;
    const { since, ...rest } = step;
    this.closed.set(id, now);
    this.write(id, { ...rest, status, at: now, spent: (step.spent ?? 0) + Math.max(0, now - since) });
  }

  stopAll(status: Status, now?: number) {
    for (const id of [...this.open]) this.stop(id, status, now);
    clearInterval(this.timer);
    this.timer = undefined;
  }

  message(message: { role: string; content?: unknown }) {
    if (message.role !== "user") return;
    const { content } = message;
    const text = typeof content === "string" ? content
      : Array.isArray(content) ? content.map(part => part?.type === "text" ? part.text : "").join("\n") : "";
    const ids = [...text.matchAll(HANDED)].map(m => m[1]);
    if (!ids.length) return;
    const now = Date.now();
    // A queued step is delivered after the answer to the one before it. Steering comes in the middle of it.
    if (this.answered && !this.children()) this.stopAll(this.aborted ? "stopped" : "unreported", now);
    this.aborted = false;
    for (const id of ids) {
      const step = this.read(id);
      if (!step || step.session && step.session !== this.session) continue;
      const { note: _, ...rest } = step;
      if (this.write(id, { ...rest, status: "working", session: this.session, pid: process.pid, at: now, since: step.since ?? now })) this.open.add(id);
    }
  }

  /** Whether the lead's last message was an answer, not a tool call. */
  reply(finished: boolean) { this.answered = finished; }

  run() {
    if (!this.busy) this.began = Date.now();
    this.busy = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Agents of a step can go on after the lead has answered, and their count arrives a moment later. */
  settle(aborted: boolean) {
    this.busy = false;
    this.answered = true;
    this.aborted = aborted;
    this.idle = Date.now();
    clearInterval(this.timer);
    let quiet = 0;
    this.timer = setInterval(() => {
      if (this.children()) { this.idle = Date.now(); quiet = 0; }
      else if (++quiet >= 2) this.stopAll(this.aborted ? "stopped" : "unreported", this.idle);
    }, 1000);
    this.timer.unref();
  }

  report(id: string, status: Status, said: string) {
    const step = this.read(id);
    if (!step) throw new Error(GONE);
    if (step.session !== this.session) throw new Error("This handoff was not given to this conversation. Nothing was recorded.");
    const note = said.replace(unprintable, " ").trim().slice(0, 1000);
    if (!note) throw new Error("Say in the note what the check showed, what you need, or how to split the step.");
    const now = Date.now();
    // Taken up again after it had stopped: count from the start of this run.
    const since = step.since ?? Math.max(this.began, this.closed.get(id) ?? 0);
    const { since: _, ...rest } = step;
    const next: Step = { ...rest, status, note, pid: process.pid, at: now };
    if (status === "working") next.since = since;
    else next.spent = (step.spent ?? 0) + Math.max(0, now - since);
    if (!this.write(id, next)) throw new Error(this.read(id) ? "The plan could not be updated. Give the result in your reply." : GONE);
    if (status === "working") this.open.add(id);
    else {
      this.open.delete(id);
      this.closed.set(id, now);
    }
    return "Recorded: step " + step.step + " " + status.replace("_", " ") + (status === "working" ? "."
      : " after " + elapsed(next.spent!) + ". Stop here. The user decides what is next.");
  }
}

export function progress(pi: ExtensionAPI, children: () => number | undefined) {
  let clock: Clock | undefined;
  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    const dir = folder();
    // The lead of a task only. Its agents have no plan to report to.
    if (ctx.mode !== "tui" || !dir || !/^[0-9a-f]{32}$/.test(process.env.SOURCE_FIRST_PAIR ?? "")) return;
    const current = clock = new Clock(dir, ctx.sessionManager.getSessionId(), children);
    pi.registerTool({
      name: "plan_update",
      label: "Plan update",
      description: "Report on a plan step that the user handed over with a handoff ID. Only you report, not your subagents. "
        + "done: the “Done when” check passed. too_big: it needs smaller steps. blocked: you need something from the user. "
        + "working: a short note during long work, or when you take the step up again.",
      parameters: Type.Object({
        handoff: Type.String({ description: "The ID that came with the step" }),
        status: StringEnum(["working", "done", "blocked", "too_big"] as const),
        note: Type.String({ description: "One or two plain sentences. done: what the check showed. too_big: the smaller steps. blocked: what you need" }),
      }),
      executionMode: "sequential",
      renderCall: args => new Text(["plan_update", String(args.status ?? "").replace("_", " "), "·", args.note ?? ""].join(" "), 0, 0),
      async execute(_id, { handoff, status, note }) {
        if (clock !== current || !/^[0-9a-f]{8}$/.test(handoff)) throw new Error("Unknown handoff. Use the ID that came with the step.");
        return { content: [{ type: "text", text: current.report(handoff, status, note) }], details: undefined };
      },
    });
  });
  pi.on("agent_start", () => clock?.run());
  pi.on("message_start", ({ message }) => clock?.message(message));
  pi.on("message_end", ({ message }) => { if (message.role === "assistant") clock?.reply(message.stopReason !== "toolUse"); });
  pi.on("agent_settled", event => clock?.settle(event.aborted));
  pi.on("session_shutdown", () => { clock?.stopAll("stopped"); clock = undefined; });
}
