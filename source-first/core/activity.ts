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
export const runners = ["bun", "npm", "pnpm", "yarn", "deno", "node", "cargo", "go", "make", "pytest", "python", "python3", "mvn", "gradle", "dotnet", "other"] as const;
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
