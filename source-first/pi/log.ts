/**
 * What happened and why, never what you were working on. An entry has a code from
 * core/log-codes.ts, numbers, random IDs and a few fixed words. There is no field for text.
 * One small append per event, so a crash or kill keeps everything before it.
 * Logging never throws, waits or retries.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, unlinkSync, writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const KINDS = [
  // Requests from Neovim
  "code", "patch", "plan", "location", "path", "inspect", "hold", "release", "places", "engine", "model", "effort", "focus",
  // Why a session started or ended
  "startup", "quit", "reload", "new", "resume", "fork",
  // Tools and dialogs
  "read", "bash", "edit", "write", "grep", "find", "ls", "apply_patch", "subagent", "codemode",
  "select", "confirm", "input", "editor", "custom",
  // Git and launcher actions
  "status", "pick", "pick_session", "pick_agent", "fleet", "open", "task", "new_task", "home", "detach", "ghostty",
  "doctor", "default", "setup_pi", "setup_editor", "typed_pi", "keys", "other",
] as const;
export type Fields = {
  op?: string; // one action, followed across programs
  ref?: string; // the Pi tab it happened to
  kind?: string;
  ms?: number; cpu?: number; status?: number; n?: number;
};
export type Source = "pi" | "nvim" | "launcher";

export const MAX_FILE = 512 * 1024, MAX_TOTAL = 20 * 1024 * 1024, MAX_DAYS = 7;
export const FILE = /^(pi|nvim|launcher)-(\d{8})-(\d{1,10})-([0-9a-f]{6})(\.old)?\.jsonl$/;
/** Written by the shell when there is no Bun to log with. Only the last occurrence is kept. */
export const NO_BUN = "launcher-missing-bun.jsonl";
const hex = /^[0-9a-f]{8}$/;
const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);
export const newOp = () => randomBytes(4).toString("hex");
export const validOp = (op: unknown) => typeof op === "string" && hex.test(op) ? op : undefined;
/** Tells checkouts apart without naming them. */
export const workspace = (root: string) => short(root);
export const directory = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "source-first", "logs");

/** Ours alone, or not used at all. */
export function checked(dir: string) {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || info.uid !== process.getuid!() || info.mode & 0o077) throw new Error("unsafe log directory");
  return true;
}

export function prune(dir = directory(), now = Date.now()) {
  try {
    if (!checked(dir)) return;
    let total = 0;
    const files = readdirSync(dir).filter(name => FILE.test(name) || name === NO_BUN)
      .map(name => ({ path: join(dir, name), info: lstatSync(join(dir, name), { throwIfNoEntry: false }) }))
      .filter(({ info }) => info).sort((a, b) => b.info!.mtimeMs - a.info!.mtimeMs);
    for (const { path, info } of files) {
      total += info!.size;
      if (total > MAX_TOTAL || now - info!.mtimeMs > MAX_DAYS * 86_400_000) unlinkSync(path);
    }
  } catch { /* the next start tries again */ }
}

export class Log {
  tab?: string;
  ws?: string;
  private readonly from: Source;
  private readonly on: boolean;
  private readonly pair?: string;
  // The same for every copy of this module in one process: Pi loads it again for a new session.
  private readonly id = short(process.pid + ":" + Math.floor(performance.timeOrigin)).slice(0, 6);
  private ready = false;
  private lost = 0;
  private torn = false;

  constructor(from: Source, pair = process.env.SOURCE_FIRST_PAIR ?? "") {
    this.from = from;
    const paired = /^[0-9a-f]{32}$/.test(pair);
    this.on = paired || from === "launcher";
    if (paired) this.pair = short(pair);
  }

  write(code: string, fields: Fields = {}) {
    if (!this.on) return;
    // The directory may have been cleared since the last entry, so try once more from the start.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const dir = directory();
        if (existsSync(join(dir, "off"))) return;
        if (!this.ready) {
          // A command that fails before Source First was ever used leaves no trace.
          if (this.from === "launcher" && !existsSync(dirname(dir))) return;
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          checked(dir);
          this.ready = true;
        }
        this.append(dir, (this.torn ? "\n" : "") + (this.lost ? this.line("log.lost", { n: this.lost }) : "") + this.line(code, fields));
        this.lost = 0;
        this.torn = false;
        return;
      } catch { this.ready = false; }
    }
    this.lost++;
  }

  private line(code: string, { op, ref, kind, ...numbers }: Fields) {
    const entry: Record<string, unknown> = { at: Date.now(), from: this.from, pid: process.pid, code };
    if (validOp(op)) entry.op = op;
    if (validOp(ref)) entry.ref = ref;
    if (kind !== undefined) entry.kind = (KINDS as readonly string[]).includes(kind) ? kind : "other";
    for (const [name, value] of Object.entries(numbers)) if (Number.isFinite(value)) entry[name] = Math.max(0, Math.round(value!));
    if (this.tab) entry.tab = this.tab;
    if (this.ws) entry.ws = this.ws;
    if (this.pair) entry.pair = this.pair;
    return JSON.stringify(entry) + "\n";
  }

  private append(dir: string, text: string) {
    const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const path = join(dir, `${this.from}-${day}-${process.pid}-${this.id}.jsonl`);
    const flags = constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW;
    let fd = openSync(path, flags, 0o600);
    try {
      if (fstatSync(fd).size > MAX_FILE) {
        closeSync(fd);
        fd = -1;
        renameSync(path, path.replace(/\.jsonl$/, ".old.jsonl"));
        fd = openSync(path, flags, 0o600);
      }
      const bytes = Buffer.from(text);
      const written = writeSync(fd, bytes);
      if (written !== bytes.length) {
        this.torn = written > 0;
        throw new Error("disk full");
      }
    } finally { if (fd >= 0) closeSync(fd); }
  }
}

export const log = new Log("pi");
