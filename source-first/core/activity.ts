/**
 * Bounded metadata, not a command log. Never put prompts, arguments, output,
 * paths, tmux addresses or control tokens into an observation.
 */
export const states = {
  lead: ["working", "waiting", "done", "error", "stopped"],
  child: ["active", "complete", "failed", "partial", "paused", "stopped", "rejected"],
  fleet: ["reported", "partial", "unknown"],
  tools: ["held", "released"],
  tool: ["returned", "error"],
  review: ["pinned", "saved"],
  check: ["passed", "failed", "timeout", "interrupted", "unavailable"],
} as const;
export type Kind = keyof typeof states;
export const runners = [
  "bun",
  "npm",
  "pnpm",
  "yarn",
  "deno",
  "node",
  "cargo",
  "go",
  "make",
  "pytest",
  "python",
  "python3",
  "mvn",
  "gradle",
  "dotnet",
  "other",
] as const;
export const toolNames = ["edit", "write", "bash", "apply_patch"] as const;
export interface Observation {
  at: number; // UTC epoch milliseconds, time observed, not a claim about when the work took place
  kind: Kind;
  state: string;
  session?: string; // Pi session UUID
  entry?: string; // Pi session entry ID, when known
  ref?: string; // opaque child/tool/check reference (hex), or numeric review checkpoint ID
  count?: number; // reported active children, or check tests passed
  omitted?: number; // reported children omitted
  failed?: number; // check tests failed
  tool?: (typeof toolNames)[number];
  runner?: (typeof runners)[number];
  freshness?: "matched" | "stale" | "unverified"; // only at check completion
  digest?: string; // matching before/after saved evidence for an explicit later comparison
}
export interface Activity extends Observation {
  project: string; // label and 12 hex digits, not a path
  task: string;
}
export interface HistoryRow extends Activity {
  id: number;
}
export interface HistoryView {
  enabled: boolean;
  rows: HistoryRow[]; // newest observation first
}
export type Comparison = "matched" | "stale" | "unverified" | "other checkout";
export const MAX_ROWS = 5000;
export const MAX_DAYS = 30;

const perKind: Record<Kind, readonly string[]> = {
  lead: [],
  tools: [],
  child: ["ref"],
  tool: ["ref", "tool"],
  fleet: ["count", "omitted"],
  review: ["ref"],
  check: ["runner", "ref", "freshness", "digest", "count", "failed"],
};
const common = ["at", "kind", "state", "task", "project"];
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const matches = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value);

// Validate on both sides of storage. Reject unknown fields rather than persisting
// arbitrary JSON (an extension's latest tool result can contain the whole file).
export function isActivity(value: unknown): value is Activity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Activity;
  if (
    !isCount(e.at) ||
    !e.at ||
    e.at > 8.64e15 ||
    !matches(e.project, /^[a-zA-Z0-9_-]{1,28}-[0-9a-f]{12}$/) ||
    !matches(e.task, /^[a-z][a-z0-9_-]{0,31}$/) ||
    typeof e.kind !== "string" ||
    !Object.hasOwn(states, e.kind) ||
    !(states[e.kind] as readonly string[]).includes(e.state)
  )
    return false;
  const pi = e.kind !== "review" && e.kind !== "check";
  if (
    Object.keys(e).some(
      (k) =>
        !common.includes(k) && !perKind[e.kind].includes(k) && !(pi && (k === "session" || k === "entry")),
    )
  )
    return false;
  if (e.session !== undefined && !matches(e.session, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/))
    return false;
  if (e.entry !== undefined && (!e.session || !matches(e.entry, /^[0-9a-f]{8,32}$/))) return false;
  if (e.kind === "review") return matches(e.ref, /^\d{20}$/);
  if (e.ref !== undefined && !matches(e.ref, /^[0-9a-f]{12,32}$/)) return false;
  if (e.kind === "child") return !!e.ref;
  if (e.kind === "tool") return !!e.tool && toolNames.includes(e.tool);
  if (e.kind === "fleet") {
    if (e.state === "unknown") return e.count === undefined && e.omitted === undefined;
    return isCount(e.count) && (e.omitted === undefined || (isCount(e.omitted) && e.omitted <= e.count));
  }
  if (e.kind === "check") {
    if (
      !e.runner ||
      !runners.includes(e.runner) ||
      !e.freshness ||
      !["matched", "stale", "unverified"].includes(e.freshness)
    )
      return false;
    if (e.digest !== undefined && (!matches(e.digest, /^[0-9a-f]{64}$/) || e.freshness === "stale"))
      return false;
    return (
      (e.freshness !== "matched" || !!e.digest) &&
      (e.count === undefined || isCount(e.count)) &&
      (e.failed === undefined || isCount(e.failed))
    );
  }
  return true;
}
