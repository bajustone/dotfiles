/** Read history without querying or reattaching to any live agent or terminal. */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { MAX_DAYS, MAX_ROWS, states, type Comparison, type HistoryRow } from "./activity.ts";
import { clearHistory, readHistory, setHistoryEnabled } from "./history-store.ts";
import { scopeAt } from "./history.ts";
import { execute, fail, profile } from "./system.ts";

const help = `Usage: source-first --history [--here] [--kind KIND] [--limit N] [--json] [--compare]
       source-first --history status | on | off | clear --yes
       source-first --timeline

Recorded observations, newest first. Not live status; use --fleet for that.
  --here        Only this checkout and task
  --kind KIND   ${Object.keys(states).join(", ")}
  --limit N     Return up to N observations (default 100, max ${MAX_ROWS})
  --compare     Compare saved check evidence with this checkout now; never rerun
  --json        Return structured metadata instead of a text list
  --timeline    Browse all projects interactively (Ctrl-S y or Space ph)
Recording is on by default for paired workspaces. Up to ${MAX_ROWS} observations
from the last ${MAX_DAYS} days. Off stops new writes. Clear deletes history only.`;

function current() {
  // Never take a stored path, remote, argument or command from a timeline row.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_OPTIONAL_LOCKS = "0";
  const git = execute(["git", "rev-parse", "--show-toplevel"], env, 2500);
  const root = git.status === 0 ? git.stdout.replace(/\n$/, "") : process.cwd();
  const scope = scopeAt(root);
  return (row: HistoryRow) => row.project === scope.project && row.task === scope.task;
}

function evidence() {
  // Same isolated reader as Space gt, including its bounds and deadline.
  const result = execute([join(profile, "run"), "evidence"], process.env, 12000);
  const digest = result.stdout.trim();
  return result.status === 0 && /^[a-f0-9]{64}$/.test(digest) ? digest : undefined;
}

function compare(row: HistoryRow, matches = current(), snapshot = evidence): Comparison {
  if (!matches(row)) return "other checkout";
  if (row.kind !== "check" || !row.digest) return "unverified";
  const digest = snapshot();
  return !digest ? "unverified" : digest === row.digest ? "matched" : "stale";
}

function description(row: HistoryRow) {
  switch (row.kind) {
    case "lead":
      return "Lead " + row.state;
    case "child":
      return "Child " + row.state + " · " + row.ref;
    case "fleet":
      return row.state === "unknown"
        ? "Child status unavailable"
        : `Children: ${row.count} active then` + (row.state === "partial" ? " · partial" : "");
    case "tools":
      return "Lead tools " + row.state;
    case "tool":
      return `Tool ${row.tool} ${row.state} · ${row.ref ?? "no reference"}`;
    case "review":
      return `Checkpoint ${row.state} · ${row.ref}`;
    case "check":
      return (
        `Check ${row.runner}: ${row.state === "timeout" ? "timeout / exit 124" : row.state}` +
        (row.count || row.failed ? ` · ${row.count ?? 0} passed, ${row.failed ?? 0} failed` : "") +
        ` · ${row.freshness} at completion`
      );
  }
}

function list(args: string[]) {
  const flag = { type: "boolean" } as const;
  const value = { type: "string" } as const;
  const { values } = parseArgs({
    args,
    options: { json: flag, here: flag, kind: value, limit: value, compare: flag },
  });
  const { kind, limit = "100" } = values;
  if (!/^[1-9][0-9]*$/.test(limit) || Number(limit) > MAX_ROWS) fail("history limit must be 1–" + MAX_ROWS);
  if (kind !== undefined && !Object.hasOwn(states, kind)) fail("unknown history kind");
  if (values.compare && kind !== undefined && kind !== "check") fail("--compare is for checks only");
  const { enabled, rows } = readHistory();
  const here = values.here || values.compare ? current() : undefined;
  const filter = values.compare ? "check" : kind;
  const selected = rows.filter((r) => (!filter || r.kind === filter) && (!here || here(r)));
  // Compare all selected checks against the same observation, not one scan per row.
  let digest: string | undefined;
  const page = selected.slice(0, Number(limit));
  if (values.compare && page.some((row) => row.digest)) {
    try {
      digest = evidence();
    } catch {
      /* unavailable is not a match */
    }
  }
  const output = page.map((row) => {
    const { digest: _, ...metadata } = row;
    const comparison = values.compare ? compare(row, here, () => digest) : undefined;
    return { ...metadata, comparison };
  });
  if (values.json) return console.log(JSON.stringify({ enabled, total: selected.length, rows: output }));
  console.log(
    `Activity history · ${output.length} of ${selected.length} · not live` +
      (enabled ? "" : " · recording off"),
  );
  for (const row of output) {
    const link = row.session ? " · Pi " + row.session + (row.entry ? "#" + row.entry : "") : "";
    const now = row.comparison ? " · now: " + row.comparison : "";
    console.log(
      `${new Date(row.at).toISOString()}  ${row.project}/${row.task}  ${description(row)}${now}${link}`,
    );
  }
}

export async function main([command, ...args]: string[]) {
  if (args.length === 1 && args[0] === "--help") return console.log(help);
  if (command === "--timeline") {
    if (args.length) fail("--timeline takes no arguments");
    const { showTimeline } = await import("./timeline.ts");
    return showTimeline(readHistory, (row) => {
      // Every explicit comparison in the popup is a fresh scan.
      try {
        return compare(row);
      } catch {
        return "unverified";
      }
    });
  }
  if (!args.length || args[0].startsWith("-")) return list(args);
  if (args.length === 1 && args[0] === "status") {
    const { enabled, rows } = readHistory();
    return console.log(
      `Activity history: ${enabled ? "on" : "off"} · ${rows.length} observations · ${MAX_DAYS} days / ${MAX_ROWS} rows`,
    );
  }
  if (args.length === 1 && (args[0] === "on" || args[0] === "off")) {
    setHistoryEnabled(args[0] === "on");
    return console.log("Activity recording: " + args[0] + ". Existing history retained.");
  }
  if (args[0] === "clear") {
    if (args.length !== 2 || args[1] !== "--yes")
      fail("delete all activity history with --history clear --yes");
    clearHistory();
    return console.log("Activity history cleared. Conversations and review checkpoints are unchanged.");
  }
  fail("invalid history command; see --history --help");
}
