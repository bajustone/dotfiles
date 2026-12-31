/** Read the diagnostic log. Every value is checked again: a log file is still only a file. */
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { checked, directory, FILE, KINDS, MAX_DAYS, NO_BUN, type Source } from "../pi/log.ts";
import { isCode, meaning, type Code } from "./log-codes.ts";

export interface Entry {
  at: number;
  from: Source;
  pid: number;
  code: Code;
  op?: string;
  ref?: string;
  kind?: string;
  tab?: string;
  ws?: string;
  pair?: string;
  ms?: number;
  cpu?: number;
  status?: number;
  n?: number;
}
export interface LogView {
  /** none: nothing has ever been logged here. */
  recording: "on" | "off" | "none";
  entries: Entry[]; // oldest first
  files: number;
  damaged: number; // lines that are cut off or not ours
}

const hex = /^[0-9a-f]{8}$/;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;

function parse(line: string, from: string, pid?: number): Entry | undefined {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line);
  } catch {
    return;
  }
  if (!raw || typeof raw !== "object" || !count(raw.at) || raw.at > 8.64e15 || !count(raw.pid)) return;
  if (raw.from !== from || (pid !== undefined && raw.pid !== pid) || !isCode(raw.code) || meaning(raw.code).derived) return;
  const entry: Entry = { at: raw.at, from: raw.from as Source, pid: raw.pid, code: raw.code };
  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (["at", "from", "pid", "code"].includes(key)) continue;
    if (["op", "ref", "tab", "ws", "pair"].includes(key) && typeof value === "string" && hex.test(value))
      entry[key as "op"] = value;
    else if (key === "kind" && (KINDS as readonly unknown[]).includes(value)) entry.kind = value as string;
    else if (["ms", "cpu", "status", "n"].includes(key) && count(value)) entry[key as "ms"] = value;
    else return; // Never pass on a field we did not write.
  }
  return entry;
}

export function readLog(now = Date.now()): LogView {
  const dir = directory(),
    view: LogView = { recording: "none", entries: [], files: 0, damaged: 0 };
  if (!checked(dir)) return view;
  const names = readdirSync(dir);
  view.recording = names.includes("off") ? "off" : "on";
  for (const name of names) {
    const match = FILE.exec(name);
    if (!match && name !== NO_BUN) continue;
    let text: string;
    try {
      const fd = openSync(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.uid !== process.getuid!() || info.size > 4 * 1024 * 1024) continue;
        text = readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    } catch {
      continue; // Pruned or rotated meanwhile.
    }
    view.files++;
    for (const line of text.split("\n")) {
      if (!line) continue;
      const entry = parse(line, match?.[1] ?? "launcher", match ? Number(match[3]) : undefined);
      if (!entry) view.damaged++;
      else if (now - entry.at <= MAX_DAYS * 86_400_000) view.entries.push(entry);
    }
  }
  // Entries of one millisecond keep the order in which their file has them.
  view.entries.sort((a, b) => a.at - b.at);
  return view;
}

export function setLogging(on: boolean): void {
  const dir = directory(),
    marker = join(dir, "off");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checked(dir);
  if (!on) return closeSync(openSync(marker, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600));
  try {
    unlinkSync(marker);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function clearLog(): number {
  const dir = directory();
  if (!checked(dir)) return 0;
  const names = readdirSync(dir).filter((name) => FILE.test(name) || name === NO_BUN);
  for (const name of names) unlinkSync(join(dir, name));
  return names.length;
}
