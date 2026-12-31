/**
 * Where this conversation worked, when that is not the checkout its pane is in. An edit has an exact
 * path; a command only says where it started. Display only: it never decides where anything runs.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { find, spot, type Spot } from "./checkout.ts";

type Kind = "edited" | "ran";
type Times = { edited?: number; ran?: number };
/** Words and how they look. The caller has the colours. */
export type Piece = { text: string; look?: "place" | "other" | "ask" | "quiet" };
export type Said = { icon: "edit" | "bash" | "gone" | "unknown"; pieces: Piece[] };

const ARGUMENT = String.raw`("(?:[^"\\]|\\.)*"|'[^']*'|(?:[^\s;&|"'\\()<>]|\\.)+)`;
const CD = new RegExp(String.raw`^[\s(]*(?:set\s+[-+][\w\s-]*?\s*(?:;|&&|\n)\s*)*cd\s+` + ARGUMENT + String.raw`\s*(?:&&|;|\n)`);
const GIT = new RegExp(String.raw`^[\s(]*git\s+(?:-c\s+\S+\s+|--[\w-]+\s+)*-C\s+` + ARGUMENT + String.raw`\s`);
/** The folder a command starts in, if it says so first. Anything that needs a shell to read is not guessed. */
export function startsIn(command: string, cwd: string): string | undefined {
  const raw = (CD.exec(command) ?? GIT.exec(command))?.[1];
  if (!raw) return;
  const quoted = raw[0] === "'";
  let path = quoted ? raw.slice(1, -1) : raw[0] === '"' ? raw.slice(1, -1).replace(/\\(["\\$`])/g, "$1") : raw.replace(/\\(.)/g, "$1");
  if (!quoted) path = path.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, homedir());
  if (raw[0] !== '"' && !quoted) path = path.replace(/^~(?=\/|$)/, homedir());
  return !quoted && /[$`*?]/.test(path) ? undefined : resolve(cwd, path);
}

/** The files a successful call wrote. */
function written(name: string, input: Record<string, unknown>, cwd: string): string[] {
  const at = (path: string) => resolve(cwd, path.replace(/^@/, "").replace(/^~(?=\/|$)/, homedir()));
  if (name === "edit" || name === "write") return typeof input.path === "string" ? [at(input.path)] : [];
  if (name !== "apply_patch") return [];
  return Object.values(input).flatMap(text => typeof text === "string"
    ? [...text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(([, path]) => at(path.trim())) : []);
}

export class Worked {
  // Since the row came: the order in which places were last seen, newest last.
  private row = new Map<string, Times>();
  private latest: { edited?: string; ran?: string; kind?: Kind } = {};
  private run = { here: false, elsewhere: false };
  private readonly all = new Map<string, Times>();
  private readonly roots = new Map<string, { root: string; ours: boolean } | undefined>();
  private readonly home?: { root: string; common: string };
  private named?: { at: number; said: string; spots: Map<string, Spot> };
  private readonly cwd: string;

  constructor(cwd: string) {
    this.cwd = cwd;
    try { this.home = find(realpathSync(cwd)); } catch { /* an unreadable checkout has no other worktrees to tell apart */ }
  }

  private place(path: string) {
    for (let dir = path; ; dir = dirname(dir)) {
      if (this.roots.has(dir)) return this.roots.get(dir);
      if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        let found: { root: string; ours: boolean } | undefined;
        try {
          const at = find(realpathSync(dir));
          found = at && { root: at.root, ours: at.common === this.home!.common };
        } catch { found = { root: dir, ours: false }; } // Git's files are there, and make no sense
        this.roots.set(dir, found);
        return found;
      }
      if (dirname(dir) === dir) return;
    }
  }

  /** One finished call. Returns whether it says anything about a place. */
  saw(name: string, input: Record<string, unknown>, ok: boolean, at = Date.now()) {
    if (!this.home) return false;
    if (name === "bash") {
      const start = typeof input.command === "string" ? startsIn(input.command, this.cwd) : undefined;
      const place = start && statSync(start, { throwIfNoEntry: false }) ? this.place(start) : undefined;
      // Whatever its exit code, it did run there.
      if (!place?.ours || place.root === this.home.root) return false;
      this.note(place.root, "ran", at);
      return true;
    }
    // A file outside any checkout, such as a note in /tmp, is no other place to work.
    const roots = ok ? new Set(written(name, input, this.cwd).flatMap(path => this.place(dirname(path))?.root ?? [])) : [];
    for (const root of roots) this.note(root, "edited", at);
    return ok && [...roots].length > 0;
  }

  private note(root: string, kind: Kind, at: number) {
    const elsewhere = root !== this.home!.root;
    this.run[elsewhere ? "elsewhere" : "here"] = true;
    const times = { ...this.all.get(root), [kind]: at };
    this.all.delete(root);
    this.all.set(root, times);
    const row = { ...this.row.get(root), [kind]: at };
    this.row.delete(root);
    this.row.set(root, row);
    this.latest = { ...this.latest, [kind]: root, kind };
    this.named = undefined;
  }

  /** A run has ended. One that edited only here has come home. */
  settle() {
    if (this.run.here && !this.run.elsewhere) {
      this.row.clear();
      this.latest = {};
    }
    this.run = { here: false, elsewhere: false };
  }

  /** What the conversation already holds, after a resume or /reload. */
  replay(branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>) {
    const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
    for (const entry of branch) {
      if (entry.type !== "message") continue;
      const { message } = entry;
      if (message.role === "user") this.settle();
      else if (message.role === "assistant") {
        for (const part of message.content) if (part.type === "toolCall") calls.set(part.id, { name: part.name, input: part.arguments });
      } else if (message.role === "toolResult") {
        for (const nested of message.nestedCalls?.calls ?? []) {
          if (nested.arguments) this.saw(nested.name, nested.arguments, nested.status === "ok", message.timestamp);
        }
        const call = calls.get(message.toolCallId);
        if (call) this.saw(call.name, call.input, !message.isError, message.timestamp);
      }
    }
    this.settle();
  }

  private spots() {
    const now = Date.now();
    if (!this.named || Math.abs(now - this.named.at) > 1000) {
      const spots = new Map([...this.row.keys()].filter(root => root !== this.home!.root).map(root => [root, spot(root)]));
      this.named = { at: now, said: JSON.stringify([...spots]), spots };
    }
    return this.named;
  }
  /** Changes when a branch is switched or a folder goes, without any call of ours. */
  get stamp() { return this.row.size ? this.spots().said : ""; }

  /** What the row can say, the most first. Each one keeps the latest place and its verb. */
  said(): Said[] {
    const home = this.home?.root;
    const elsewhere = [...this.row.keys()].filter(root => root !== home);
    if (!home || !elsewhere.length) return [];
    const { spots } = this.spots();
    let { edited, ran } = this.latest;
    if (edited && edited === ran) ran = undefined; // in the same place, the edit is the surer of the two
    const kind: Kind = !ran ? "edited" : !edited ? "ran" : this.latest.kind!;
    const first = kind === "edited" ? edited! : ran!;
    const verb = kind === "edited" ? "edited in " : "ran in ";
    const name = (root: string, short: boolean, look: Piece["look"]): Piece[] => {
      const at = spots.get(root)!;
      if (!at.known) return [{ text: "elsewhere, checkout unknown" }];
      if (at.gone) return [{ text: at.names[0], look: "ask" }, { text: ", folder gone", look: "quiet" }];
      if (!this.ours(root)) return [{ text: "…/" + basename(root), look }, { text: ", other repo", look: "quiet" }];
      return [{ text: at.names[short ? at.names.length - 1 : 0], look }];
    };
    const count = (n: number): Piece[] => n > 0 ? [{ text: ` and ${n} more`, look: "quiet" }] : [];
    if (first === home) {
      const [edits, runs] = (["edited", "ran"] as const).map(k => elsewhere.filter(root => this.row.get(root)![k]));
      const other = (edits.length ? edits : runs).at(-1)!;
      const lead = edits.length ? "edited here, also in " : "edited here, also ran in ";
      return [false, true].map(short => ({ icon: "edit", pieces: [{ text: lead }, ...name(other, short, "place"), ...count(elsewhere.length - 1)] }));
    }
    const state = spots.get(first)!;
    const icon = !state.known ? "unknown" : state.gone ? "gone" : kind === "edited" ? "edit" : "bash";
    const start = (short: boolean): Piece[] => [{ text: state.known ? verb : verb.replace("in ", "") }, ...name(first, short, "place")];
    const second = kind === "edited" ? ran : edited;
    const others = elsewhere.length - 1;
    if (second === home) return [false, true].map(short => ({ icon, pieces: [...start(short), { text: ", edited here" }, ...count(others)] }));
    const tail = [...start(false)];
    const both = second ? [false, true].map((short): Said => ({ icon, pieces:
      [...tail, { text: kind === "edited" ? ", ran in " : ", edited in " }, ...name(second, short, "other"), ...count(others - 1)] })) : [];
    return [...both, ...[false, true].map((short): Said => ({ icon, pieces: [...start(short), ...count(others)] }))];
  }
  /** Only the latest place, for a pane without a second row. */
  brief(): Said[] {
    const at = this.said().slice(-2);
    return at.map(({ icon, pieces }) => ({ icon, pieces: pieces.filter(({ text }) => !/^ and \d+ more$/.test(text)) }));
  }
  private ours(root: string) { return this.place(root)?.ours !== false; }

  /** For the list in the paired Neovim. Other Pi tabs of this window write to the same file. */
  publish() {
    const pair = process.env.SOURCE_FIRST_PAIR ?? "";
    if (!/^[0-9a-f]{32}$/.test(pair) || !this.all.size) return;
    try {
      const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "source-first", "turns", pair);
      const file = join(dir, "worked");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      let known: Record<string, Times> = {};
      try { known = JSON.parse(readFileSync(file, "utf8")); } catch { /* the first one */ }
      for (const [root, times] of this.all) {
        const old = known[root] ?? {};
        known[root] = { edited: Math.max(old.edited ?? 0, times.edited ?? 0) || undefined, ran: Math.max(old.ran ?? 0, times.ran ?? 0) || undefined };
      }
      const next = file + "." + randomBytes(4).toString("hex");
      writeFileSync(next, JSON.stringify(known), { mode: 0o600 });
      renameSync(next, file);
    } catch { /* the list then shows only what Git knows */ }
  }
}

/** Follow the calls of each session, also those made inside a script. */
export function follow(pi: ExtensionAPI, changed: () => void) {
  let worked: Worked | undefined, stamp = "", timer: ReturnType<typeof setInterval> | undefined;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    worked = new Worked(ctx.cwd);
    worked.replay(ctx.sessionManager.getBranch());
    worked.publish();
    clearInterval(timer);
    timer = setInterval(() => {
      const now = worked?.stamp ?? "";
      if (now !== stamp) { stamp = now; changed(); }
    }, 1500);
    timer.unref();
  });
  pi.on("session_shutdown", () => { clearInterval(timer); timer = worked = undefined; });
  pi.on("session_tree", (_event, ctx) => {
    if (!worked) return;
    worked = new Worked(ctx.cwd);
    worked.replay(ctx.sessionManager.getBranch());
    changed();
  });
  // A refused call never gets here, and one inside a script does.
  pi.on("tool_result", event => {
    if (!worked?.saw(event.toolName, event.input, !event.isError)) return;
    worked.publish();
    changed();
  });
  pi.on("agent_settled", () => { worked?.settle(); changed(); });
  return () => worked;
}
