/**
 * An unsent draft and its staged source, kept beside the task while Pi is closed. They belong to one
 * conversation and are read once, by the Pi that opens it again.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Tray } from "./context.ts";

type Kept = { version: 1; draft: string; staged: ReturnType<Tray["save"]> };

/** What this task keeps while it is closed. Neovim has its own files there. */
function folder() {
  const lead = /^([A-Za-z0-9_-]+-[0-9a-f]{12})\/([a-z][a-z0-9_-]{0,31})$/.exec(process.env.SOURCE_FIRST_LEAD ?? "");
  if (!lead) return;
  const base = process.env.XDG_STATE_HOME;
  return join(base && isAbsolute(base) ? base : join(homedir(), ".local/state"), "source-first/restore", lead[1] + "." + lead[2]);
}

/** Where the plan is, for the lead of a task only. Its agents have none. */
export const planFolder = (ctx: ExtensionContext) =>
  ctx.mode === "tui" && /^[0-9a-f]{32}$/.test(process.env.SOURCE_FIRST_PAIR ?? "") ? folder() : undefined;

/** The planning questions of this conversation, while they are open. Discarding the plan removes it. */
export function interviewFile(ctx: ExtensionContext) {
  const dir = planFolder(ctx), id = ctx.sessionManager.getSessionId();
  return dir && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? join(dir, "plan-interview-" + id + ".json") : undefined;
}

function place(conversation: string) {
  const dir = folder();
  if (!dir || !/^[a-zA-Z0-9_-]{1,128}$/.test(conversation)) return;
  return { dir, file: join(dir, "pi-" + conversation + ".json") };
}

export function keep(conversation: string, draft: string, tray: Tray) {
  const to = place(conversation);
  if (!to) return;
  try {
    if (!draft.trim() && !tray.count) return rmSync(to.file, { force: true });
    mkdirSync(to.dir, { recursive: true, mode: 0o700 });
    const kept: Kept = { version: 1, draft, staged: tray.save() };
    writeFileSync(to.file + ".new", JSON.stringify(kept), { mode: 0o600 });
    renameSync(to.file + ".new", to.file);
  } catch { /* Never hold up Pi's exit. */ }
}

/** The draft of this conversation, if there is one. Its staged source goes back to the tray. */
export function bring(conversation: string, tray: Tray) {
  const from = place(conversation);
  if (!from) return "";
  try {
    const kept = JSON.parse(readFileSync(from.file, "utf8")) as Kept;
    rmSync(from.file, { force: true });
    if (kept.version !== 1 || typeof kept.draft !== "string") return "";
    tray.load(kept.staged);
    return kept.draft;
  } catch { return ""; }
}
