/** One-shot observation sink for a paired editor or native Pi. No RPC, no tmux commands. */
import { basename, dirname } from "node:path";
import { isActivity, type Activity } from "./activity.ts";
import { appendHistory } from "./history-store.ts";
import { identity } from "./projects.ts";
import { worktrees } from "./system.ts";

// The callers run in the canonical checkout, not a file's directory or the
// editor's current :lcd. Managed tasks use the workspace name of their owner.
export function scopeAt(root: string) {
  if (dirname(dirname(root)) === worktrees) return { project: basename(dirname(root)), task: basename(root) };
  return { project: identity(root), task: "main" };
}

export function record(root: string, input: unknown): void {
  if (!/^[0-9a-f]{32}$/.test(process.env.SOURCE_FIRST_PAIR ?? "")) return;
  if (!Array.isArray(input) || !input.length || input.length > 64) return;
  const scope = scopeAt(root);
  const events: Activity[] = [];
  const now = Date.now();
  for (const item of input) {
    if (!item || typeof item !== "object" || "project" in item || "task" in item) return;
    const event: unknown = { ...item, ...scope };
    if (!isActivity(event) || Math.abs(now - event.at) > 60_000) return;
    events.push(event);
  }
  appendHistory(events);
}

export async function main(args: string[]) {
  if (args.length !== 1 || args[0] !== "record") throw new Error("invalid history operation");
  // A single small batch is all an observer can send. Never read an unlimited
  // body or echo the data on errors. History must not block a check or a turn.
  try {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of Bun.stdin.stream()) {
      size += part.byteLength;
      if (size > 64 * 1024) return;
      parts.push(part);
    }
    record(process.cwd(), JSON.parse(Buffer.concat(parts).toString("utf8")));
  } catch {
    /* Best effort; a later observation is independent, never replayed. */
  }
}
