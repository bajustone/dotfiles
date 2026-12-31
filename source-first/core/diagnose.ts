/**
 * --logs, --explain and --diagnose. The report is for a person or an AI that was not there:
 * what is known, what is not, and where to look next. It changes nothing.
 */
import { createConnection } from "node:net";
import { parseArgs } from "node:util";
import { MAX_DAYS, workspace, type Source } from "../pi/log.ts";
import { codes, isCode, meaning, type Code, type Level } from "./log-codes.ts";
import { descendants } from "./closing.ts";
import { clearLog, readLog, setLogging, type Entry, type LogView } from "./log-store.ts";
import * as pi from "./pi-profile.ts";
import { canonical, execute, fail, socket } from "./system.ts";

const names: Record<Source, string> = { pi: "Pi", nvim: "Neovim", launcher: "source-first" };
const levels: Level[] = ["info", "warn", "error"];
const PROBLEMS = 12,
  TIMELINE = 40,
  BRIEF = 5000; // a warning that is over sooner is only noted

const help = `Usage: source-first --diagnose [--since 15m] [--here] [--json]
       source-first --explain CODE
       source-first --logs [--since 1h] [--component pi|nvim|launcher] [--level warn|error] [--op ID] [--code CODE]
                           [--here] [--limit N] [--json]
       source-first --logs status | on | off | clear --yes

  --diagnose    Problems first, then what never finished, what runs now and a short timeline
  --explain     What a code means, its likely causes, the source file and the next check
  --logs        Entries, oldest first (default: the last 200)
  --since       A period such as 90s, 15m, 2h or 3d
  --here        Only this checkout
  --op ID       One action, in every program it passed through
  --json        --logs prints one entry per line; --diagnose prints one object

Logging is on for paired workspaces. Entries are kept for ${MAX_DAYS} days in owner-only files. They have
codes, times, durations, random IDs and fixed words. They never have prompts, source, file or
task names, commands or error messages. Off stops new entries. Clear deletes this log only.`;

// ── What runs now ─────────────────────────────────────────────────────────────

export interface Pane {
  from: "pi" | "nvim";
  pid: number;
  task?: string;
  parked: boolean;
  /** Milliseconds until it answered, or why there is no answer. */
  answer: number | "none" | "exited" | "unlinked";
  state?: string;
  exit?: string;
}
const WAIT = 1500;

/** An empty request: Pi rejects it without doing anything, but only while its event loop runs. */
function askPi(path: string): Promise<Pane["answer"]> {
  return new Promise((resolve) => {
    const began = performance.now();
    const done = (answer: Pane["answer"]) => {
      clearTimeout(timer);
      client.destroy();
      resolve(answer);
    };
    const client = createConnection(path, () => client.write("{}\n"));
    const timer = setTimeout(() => done("none"), WAIT);
    client.once("data", () => done(performance.now() - began));
    client.once("error", () => done("unlinked"));
  });
}
async function askNvim(server: string): Promise<Pane["answer"]> {
  const began = performance.now();
  const child = Bun.spawn(["nvim", "--server", server, "--remote-expr", "1"], {
    stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: WAIT, killSignal: "SIGKILL",
  });
  await child.exited;
  return child.signalCode ? "none" : child.exitCode === 0 ? performance.now() - began : "unlinked";
}

/** `logged` has the processes with a log: Neovim's core is a child of the one in the pane. */
export async function running(logged: Set<number>): Promise<Pane[] | string> {
  const fields = ["@sf-role", "pane_pid", "pane_dead", "pane_dead_status", "pane_dead_signal", "@sf-task", "@sf-context", "@sf-state", "@sf-server"];
  let text: string;
  try {
    const result = execute(["tmux", "-N", "-S", socket, "list-panes", "-a", "-F", fields.map((f) => `#{${f}}`).join("\t")], process.env, 2000);
    if (result.status !== 0) return "The Source First tmux server is not running.";
    text = result.stdout;
  } catch {
    return "The Source First tmux server did not answer in two seconds.";
  }
  return Promise.all(
    text.split("\n").flatMap((row) => {
      const [role, pid, dead, status, signal, task, context, state, server] = row.split("\t");
      if (!["PI", "PI-PARKED", "SOURCE"].includes(role) || !/^\d+$/.test(pid)) return [];
      const pane: Pane = { from: role === "SOURCE" ? "nvim" : "pi", pid: Number(pid), parked: role === "PI-PARKED", answer: "exited" };
      if (/^[a-z][a-z0-9_-]{0,31}$/.test(task)) pane.task = task;
      if (dead === "1") {
        pane.exit = /^[a-zA-Z0-9]{1,8}$/.test(signal) ? "signal " + signal.toUpperCase() : /^\d+$/.test(status) ? "status " + status : undefined;
        return [Promise.resolve(pane)];
      }
      if (pane.from === "nvim") pane.pid = descendants([pid]).map(Number).find((p) => logged.has(p)) ?? pane.pid;
      if (/^(idle|working|waiting|done|error|stopped)$/.test(state)) pane.state = state;
      const suffix = /^[0-9a-f]{32}:\d+:([a-zA-Z0-9]{6})$/.exec(context)?.[1];
      const asked: Pane["answer"] | Promise<Pane["answer"]> = pane.from === "pi" ? (suffix ? askPi(`/tmp/sf-ctx-${suffix}/lead.sock`) : "unlinked")
        : server?.startsWith("/") ? askNvim(server) : "unlinked";
      return [Promise.resolve(asked).then((answer) => ({ ...pane, answer }))];
    }),
  );
}

// ── What the log says ─────────────────────────────────────────────────────────

export interface Problem {
  code: Code; level: Level; means: string; unknown?: string;
  who: string; count: number; first: number; last: number; ops: string[];
  longest?: number; status?: number[];
  /** When it was over, if the last one is. */
  recovered?: number;
}
export interface Unfinished { code: Code; who: string; op: string; kind?: string; at: number; ms: number; note: string }
export interface Report {
  schema: 1;
  from: number; to: number; here?: string;
  recording: LogView["recording"];
  entries: number; damaged: number;
  gaps: string[]; notes: string[];
  now: Pane[] | string;
  problems: Problem[]; moreProblems: number;
  unfinished: Unfinished[];
  timeline: Entry[]; earlier: number;
}
const who = (e: { from: Source; pid: number }) => names[e.from] + " " + e.pid;

/** Pure, so that every conclusion can be tested. `alive` says whether a process still runs. */
export function analyse(
  view: LogView, now: Pane[] | string, from: number, to: number, alive: (pid: number) => boolean, here?: string,
): Report {
  // Openings before the period can still explain what never finished in it.
  const all = view.entries.filter((e) => e.at <= to && (!here || !e.ws || e.ws === here));
  const entries = all.filter((e) => e.at >= from);
  const gaps: string[] = [], notes: string[] = [];
  const panes = typeof now === "string" ? [] : now;

  if (view.recording === "none") gaps.push("Nothing has ever been logged here. Open a new Source First window to start.");
  else if (view.recording === "off") gaps.push("Logging is off. Turn it on with: source-first --logs on");
  else if (!entries.length) gaps.push("Nothing was logged in this period. That does not mean nothing went wrong.");
  const known = new Set(view.entries.map((e) => e.pid));
  for (const pane of panes)
    if (view.recording === "on" && pane.answer !== "exited" && !known.has(pane.pid))
      gaps.push(`${who(pane)} is running but has no log. It started before logging was added, or cannot write. Its silence proves nothing.`);
  if (view.damaged) gaps.push(`${view.damaged} damaged log line(s) were skipped.`);

  const extra: Entry[] = [];
  // A process whose last words are not a goodbye did not close normally.
  const last = new Map<string, Entry>();
  for (const e of all) if (e.from !== "launcher") last.set(e.from + e.pid, e);
  const gone = (e: Entry) => !alive(e.pid);
  for (const e of last.values()) {
    const goodbye = e.code === "editor.exited" || (e.code === "session.ended" && e.kind === "quit");
    if (!goodbye && e.at >= from && gone(e)) extra.push({ ...e, code: "process.died", op: undefined, ms: undefined, kind: undefined });
  }
  // A tab that is gone is only a problem if nobody closed it.
  for (const e of entries)
    if (e.code === "tab.gone" && !all.some((o) => (o.code === "tab.closed" && o.ref === e.ref) ||
        (o.code === "session.ended" && o.kind === "quit" && o.tab === e.ref)))
      extra.push({ ...e, code: "tab.vanished" });
  // Several programs that stop for the same moment: it was the computer, not one of them.
  const asleep = new Set<Entry>();
  const paused = entries.filter((e) => e.code === "pi.paused" || e.code === "editor.paused");
  for (const e of paused) {
    const same = paused.filter((o) => Math.abs(o.at - e.at) < 3000);
    if (new Set(same.map((o) => o.pid)).size < 2 || asleep.has(e)) continue;
    same.forEach((o) => asleep.add(o));
    const longest = Math.max(...same.map((o) => o.ms ?? 0));
    notes.push(`Several programs paused together until ${clock(e.at)} for up to ${duration(longest)}. The computer slept or was overloaded.`);
  }

  // What is over already is no reason to look for a cause.
  const over = (e: Entry) => {
    const { clears } = meaning(e.code);
    return clears ? all.slice(all.indexOf(e) + 1).find((o) => o.pid === e.pid && o.code === clears)?.at : undefined;
  };
  const brief = new Map<Code, number>();

  const groups = new Map<string, Problem>();
  for (const e of [...entries, ...extra]) {
    const { level, means, unknown } = meaning(e.code);
    if (level === "info" || asleep.has(e)) continue;
    const recovered = over(e);
    if (recovered !== undefined && recovered - e.at < BRIEF) {
      brief.set(e.code, (brief.get(e.code) ?? 0) + 1);
      continue;
    }
    const key = e.code + who(e);
    const p = groups.get(key) ?? { code: e.code, level, means, unknown, who: who(e), count: 0, first: e.at, last: e.at, ops: [] };
    p.count++;
    p.recovered = recovered; // entries are in order, so the last one decides
    p.first = Math.min(p.first, e.at);
    p.last = Math.max(p.last, e.at);
    if (e.op && p.ops.length < 5) p.ops.push(e.op);
    if (e.ms !== undefined) p.longest = Math.max(p.longest ?? 0, e.ms);
    if (e.status !== undefined && !p.status?.includes(e.status)) (p.status ??= []).push(e.status);
    groups.set(key, p);
  }
  for (const [code, count] of brief) notes.push(`${code} was over within ${BRIEF / 1000} seconds${count > 1 ? `, ${count} times` : ""}, so it is not listed as a problem.`);
  const problems = [...groups.values()].sort((a, b) => levels.indexOf(b.level) - levels.indexOf(a.level) ||
    Number(a.recovered !== undefined) - Number(b.recovered !== undefined) || b.last - a.last);

  // What started and never ended. A session's end takes everything in it along.
  const unfinished: Unfinished[] = [];
  const open = new Map<string, Entry>();
  for (const e of all) {
    if (e.code === "session.ended" || e.code === "editor.exited")
      for (const [op, start] of open) if (start.pid === e.pid) open.delete(op);
    if (!e.op) continue;
    if (meaning(e.code).ends) open.set(e.from + e.op, e);
    else {
      const start = open.get(e.from + e.op);
      if (start && meaning(start.code).ends!.includes(e.code)) open.delete(e.from + e.op);
    }
  }
  for (const start of open.values()) {
    const running = !gone(start);
    // Ended with its process before this period: old news.
    if (!running && (last.get(start.from + start.pid)?.at ?? 0) < from) continue;
    const ms = to - start.at;
    if (running && ms < 2000) continue;
    const reached = (code: Code) => all.some((e) => e.op === start.op && e.code === code);
    unfinished.push({
      code: start.code, who: who(start), op: start.op!, kind: start.kind, at: start.at, ms,
      note: !running ? "its process ended first"
        : start.code === "provider.sent" ? (reached("provider.output") ? "the model began to answer, but has not finished"
          : reached("provider.responded") ? "the request was accepted, but no output from the model was logged" : "nothing has come back from the provider")
        : start.code === "bridge.sent" ? (reached("bridge.received") ? "Pi received it" : "Pi did not log receiving it")
        : start.code === "dialog.opened" ? "Pi is waiting for you" : "still going",
    });
  }
  unfinished.sort((a, b) => b.at - a.at);

  const timeline = [...entries, ...extra].sort((a, b) => a.at - b.at);
  return {
    schema: 1, from, to, here, recording: view.recording, entries: entries.length, damaged: view.damaged, gaps, notes, now,
    problems: problems.slice(0, PROBLEMS), moreProblems: Math.max(0, problems.length - PROBLEMS),
    unfinished: unfinished.slice(0, PROBLEMS),
    timeline: timeline.slice(-TIMELINE), earlier: Math.max(0, timeline.length - TIMELINE),
  };
}

// ── Words ─────────────────────────────────────────────────────────────────────

const two = (n: number, size = 2) => String(n).padStart(size, "0");
function clock(at: number, day = false) {
  const d = new Date(at);
  const time = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${two(d.getMilliseconds(), 3)}`;
  return day ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}` : time;
}
function zone() {
  const minutes = -new Date().getTimezoneOffset();
  return (minutes < 0 ? "-" : "+") + two(Math.floor(Math.abs(minutes) / 60)) + ":" + two(Math.abs(minutes) % 60);
}
function duration(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : ms < 90_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`;
}
function row(e: Entry, day = false) {
  const facts = [
    e.kind, e.status !== undefined && "HTTP " + e.status, e.n !== undefined && e.n + " entries", e.ms !== undefined && duration(e.ms),
    e.cpu !== undefined && "cpu " + duration(e.cpu), e.ref && "tab " + e.ref, e.op && "op " + e.op,
  ].filter(Boolean);
  return `${clock(e.at, day)}  ${meaning(e.code).level.padEnd(5)}  ${who(e).padEnd(13)}  ${e.code.padEnd(21)}  ${facts.join(" · ")}`.trimEnd();
}
function pane(p: Pane) {
  const answer = typeof p.answer === "number" ? `answers in ${duration(p.answer)}`
    : p.answer === "none" ? `DOES NOT ANSWER within ${duration(WAIT)}`
    : p.answer === "exited" ? "has exited" + (p.exit ? " with " + p.exit : "")
    : p.from === "pi" ? "runs, but has no connection for Neovim" : "runs, but could not be asked";
  return `${who(p).padEnd(13)}  ${[p.task ?? (p.parked ? "background tab" : "?"), p.state && p.answer !== "exited" ? "last said " + p.state : "", answer].filter(Boolean).join(" · ")}`;
}

export function render(r: Report, versions: string[]): string {
  const out = [
    `SOURCE FIRST DIAGNOSIS  ${clock(r.from, true)} to ${clock(r.to)} (local time, UTC${zone()})`,
    versions.join(" · "), "",
    `COVERAGE  ${r.entries} entries${r.here ? " from this checkout" : ""}${r.gaps.length ? "" : ". Every running program is logging."}`,
    ...r.gaps.map((gap) => "  UNKNOWN  " + gap), ...r.notes.map((note) => "  NOTE     " + note), "",
    "RUNNING NOW",
    ...(typeof r.now === "string" ? ["  " + r.now] : r.now.length ? r.now.map((p) => "  " + pane(p)) : ["  No Source First programs."]),
  ];
  const stuck = typeof r.now === "string" ? [] : r.now.filter((p) => p.answer === "none");
  if (stuck.length) out.push("  UNKNOWN  Why a program does not answer. It can be frozen, busy, stopped, or waiting at a prompt.");
  out.push("", "PROBLEMS" + (r.problems.length ? "" : r.entries ? "  None were recorded." : "  Nothing was recorded, so this is not an all-clear."));
  for (const p of r.problems) {
    const when = p.count === 1 ? clock(p.last) : `${p.count} times, ${clock(p.first)} to ${clock(p.last)}`;
    const facts = [p.longest !== undefined && "up to " + duration(p.longest), p.status && "HTTP " + p.status.join(", "), p.ops.length && "op " + p.ops.join(", ")].filter(Boolean);
    out.push(`  ${p.level.toUpperCase().padEnd(5)}  ${p.code}  ${p.who} · ${when}${facts.length ? " · " + facts.join(" · ") : ""}`, `         ${p.means}.`.replace(/\.\.$/, "."));
    if (p.recovered !== undefined) out.push(`         Recovered at ${clock(p.recovered)}, after ${duration(p.recovered - p.last)}.`);
    else if (p.unknown) out.push("         UNKNOWN  " + p.unknown);
  }
  if (r.moreProblems) out.push(`  ${r.moreProblems} more. See: source-first --logs --level warn`);
  if (r.unfinished.length) {
    out.push("", "NOT FINISHED");
    for (const u of r.unfinished)
      out.push(`  ${u.code}  ${u.who} · ${[u.kind, "since " + clock(u.at) + " (" + duration(u.ms) + ")", u.note, "op " + u.op].filter(Boolean).join(" · ")}`);
  }
  if (r.timeline.length)
    out.push("", "TIMELINE" + (r.earlier ? `  last ${r.timeline.length}; ${r.earlier} earlier entries left out` : ""), ...r.timeline.map((e) => "  " + row(e)));
  const next = [...new Set([...r.problems.map((p) => p.code), ...r.unfinished.map((u) => u.code)])].slice(0, 3).map((code) => `source-first --explain ${code}`);
  const op = r.problems.find((p) => p.ops.length)?.ops[0];
  if (op) next.push(`source-first --logs --op ${op}`);
  if (next.length) out.push("", "NEXT", ...next.map((line) => "  " + line));
  return out.join("\n");
}

function explain(code?: string) {
  if (!isCode(code)) {
    const list = Object.keys(codes).map((name) => `  ${name.padEnd(22)}${meaning(name as Code).means}`);
    if (code !== undefined) fail(`unknown code; see source-first --explain`);
    return console.log("Codes in the log. Explain one with: source-first --explain CODE\n\n" + list.join("\n"));
  }
  const m = meaning(code);
  console.log([
    `${code}  (${m.level})`, m.means + (m.means.endsWith(".") ? "" : "."),
    ...(m.causes ? ["", "Likely causes", ...m.causes.map((cause) => "  - " + cause)] : []),
    ...(m.unknown ? ["", "The log cannot tell", "  " + m.unknown] : []),
    ...(m.next ? ["", "Next", "  " + m.next] : []),
    "", (m.derived ? "Concluded in  " : "Written in  ") + m.source,
  ].join("\n"));
}

// ── Commands ──────────────────────────────────────────────────────────────────

function period(text: string) {
  const match = /^([1-9]\d{0,4})(s|m|h|d)$/.exec(text);
  const ms = match && Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as "s"];
  if (!ms || ms > MAX_DAYS * 86_400_000) fail(`--since needs a period up to ${MAX_DAYS}d, such as 15m or 2h`);
  return ms;
}
function checkout() {
  // The same as both programs log: the directory the workspace was opened in.
  try {
    const git = execute(["git", "rev-parse", "--show-toplevel"], process.env, 2500);
    if (git.status === 0) return workspace(canonical(git.stdout.replace(/\n$/, "")));
  } catch {
    /* no Git: this directory */
  }
  return workspace(canonical(process.cwd()));
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
function versions() {
  const found = [["nvim", "--version"], ["pi", "--version"], ["node", "--version"], ["tmux", "-V"]].map((cmd) => {
    try {
      const line = execute(cmd, process.env, 3000).stdout.split("\n")[0].trim().replace(/^(NVIM|tmux) /, "");
      return cmd[0] + " " + (/^[\w.+-]{1,40}$/.test(line) ? line : "?");
    } catch {
      return cmd[0] + " missing";
    }
  });
  return [...found, "bun " + Bun.version, "Pi adapter " + (pi.installed() ? "current" : "OUTDATED; run source-first --setup-pi")];
}

const flag = { type: "boolean" } as const, value = { type: "string" } as const;
export async function main([command, ...args]: string[]) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return console.log(help);
  if (command === "--explain") {
    if (args.length > 1) fail("--explain takes one code");
    return explain(args[0]);
  }
  if (command === "--diagnose") {
    const { values } = parseArgs({ args, options: { since: value, here: flag, json: flag } });
    const to = Date.now(), from = to - period(values.since ?? "15m");
    const view = readLog(to);
    const now = await running(new Set(view.entries.map((e) => e.pid)));
    const report = analyse(view, now, from, to, alive, values.here ? checkout() : undefined);
    return console.log(values.json ? JSON.stringify({ ...report, versions: versions() }) : render(report, versions()));
  }
  if (args.length && !args[0].startsWith("-")) {
    const [action, ...rest] = args;
    if (action === "status" && !rest.length) {
      const { recording, entries, files, damaged } = readLog();
      return console.log(`Diagnostic log: ${recording === "none" ? "on, nothing written yet" : recording} · ${entries.length} entries in ${files} files · ${MAX_DAYS} days` + (damaged ? ` · ${damaged} damaged lines` : ""));
    }
    if ((action === "on" || action === "off") && !rest.length) {
      setLogging(action === "on");
      return console.log(`Diagnostic log: ${action}. Existing entries are kept.`);
    }
    if (action === "clear") {
      if (rest.length !== 1 || rest[0] !== "--yes") fail("delete the diagnostic log with --logs clear --yes");
      return console.log(`Diagnostic log cleared: ${clearLog()} files. Activity history and conversations are unchanged.`);
    }
    fail("invalid log command; see --logs --help");
  }
  const { values } = parseArgs({ args, options: { since: value, component: value, level: value, op: value, code: value, here: flag, limit: value, json: flag } });
  const { component: from, level, op, code, limit = "200" } = values;
  if (from !== undefined && !Object.hasOwn(names, from)) fail("--component needs pi, nvim or launcher");
  if (level !== undefined && !levels.includes(level as Level)) fail("--level needs info, warn or error");
  if (op !== undefined && !/^[0-9a-f]{8}$/.test(op)) fail("--op needs the eight characters shown after op");
  if (code !== undefined && !isCode(code)) fail("unknown code; see source-first --explain");
  if (!/^[1-9]\d{0,5}$/.test(limit)) fail("invalid --limit");
  const start = values.since === undefined ? 0 : Date.now() - period(values.since), here = values.here ? checkout() : undefined;
  const view = readLog();
  const found = view.entries.filter((e) => e.at >= start && (!from || e.from === from) && (!op || e.op === op) && (!code || e.code === code) &&
    (!here || e.ws === here) && (!level || levels.indexOf(meaning(e.code).level) >= levels.indexOf(level as Level)));
  const page = found.slice(-Number(limit));
  if (values.json) {
    for (const e of page) console.log(JSON.stringify({ time: new Date(e.at).toISOString(), level: meaning(e.code).level, ...e }));
    return;
  }
  console.log(`Diagnostic log · ${page.length} of ${found.length} entries · local time, UTC${zone()}` + (view.recording === "off" ? " · logging is off" : view.recording === "none" ? " · nothing has been logged yet" : ""));
  for (const e of page) console.log(row(e, true));
}
