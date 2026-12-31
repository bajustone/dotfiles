import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directory, FILE, KINDS, Log, MAX_FILE, NO_BUN, prune, type Fields } from "../pi/log.ts";
import { analyse, render, type Pane } from "./diagnose.ts";
import { codes, exits, isCode, meaning, type Code } from "./log-codes.ts";
import { clearLog, readLog, setLogging, type Entry, type LogView } from "./log-store.ts";

const PAIR = "ab".repeat(16), saved = process.env.XDG_STATE_HOME;
let state: string;
beforeEach(() => { process.env.XDG_STATE_HOME = state = mkdtempSync(join(realpathSync(tmpdir()), "sf-log.")); });
afterEach(() => {
  if (saved === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = saved;
  rmSync(state, { recursive: true, force: true });
});
const files = () => readdirSync(directory()).filter((name) => name.endsWith(".jsonl"));
const root = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(root, path), "utf8");

test("every code that is written has an explanation, and every explanation is used", () => {
  const written = new Set<string>();
  for (const dir of ["pi", "nvim", "core"])
    for (const name of readdirSync(join(root, dir)).filter((n) => /\.(ts|lua)$/.test(n) && !/log-codes|\.test\.|diagnose/.test(n)))
      for (const [, code] of source(join(dir, name)).matchAll(/["']((?:bridge|link|session|run|provider|tool|dialog|pi|agents|history|tab|editor|git|save|launcher|log)\.[a-z_]+)["']/g))
        if (!code.endsWith(".ts") && !code.endsWith("_")) written.add(code);
  for (const outcome of source("nvim/log.lua").match(/local exits = \{[^}]+\}/)![0].matchAll(/'([a-z_]+)'/g)) written.add("bridge." + outcome[1]);
  written.add("bridge.helper_failed").add("launcher.missing_bun");
  // Words of other systems that look like codes.
  for (const other of ["tool.render", "tool.result", "log.lua", "history.db"]) written.delete(other);
  expect([...written].filter((code) => !isCode(code))).toEqual([]);
  expect(Object.keys(codes).filter((code) => !meaning(code as Code).derived && !written.has(code))).toEqual([]);
  for (const code of Object.keys(codes) as Code[]) {
    const { source: file, ends, clears } = meaning(code);
    if (clears) expect(isCode(clears)).toBe(true);
    expect(existsSync(join(root, file.replace(/^source-first\//, "")))).toBe(true);
    for (const end of ends ?? []) expect(isCode(end)).toBe(true);
  }
});
test("the helper and Neovim agree on the exit codes", () => {
  const lua = source("nvim/log.lua").match(/local exits = \{[^}]+\}/)![0];
  for (const [code, exit] of Object.entries(exits)) expect(lua).toContain(`[${exit}] = '${code.slice(7)}'`);
});
test("entries are private, bounded and hold no text whatever a caller passes", () => {
  const log = new Log("pi", PAIR);
  const text = "secret /Users/me/private.ts sk-12345";
  log.write("bridge.ok", { op: text, ref: text, kind: text, ms: text, status: NaN, extra: text } as unknown as Fields);
  log.write("bridge.ok", { op: "a7c93e21", kind: "code", ms: 1.6 });
  const [name] = files();
  expect(name).toMatch(FILE);
  expect(lstatSync(directory()).mode & 0o777).toBe(0o700);
  expect(lstatSync(join(directory(), name)).mode & 0o777).toBe(0o600);
  const raw = readFileSync(join(directory(), name), "utf8");
  expect(raw).not.toMatch(/secret|private|sk-|\/|abab/);
  const { entries, damaged } = readLog();
  expect(damaged).toBe(0);
  expect(entries.map(({ at: _, pid: __, pair: ___, ...e }) => e)).toEqual([
    { from: "pi", code: "bridge.ok", kind: "other" },
    { from: "pi", code: "bridge.ok", op: "a7c93e21", kind: "code", ms: 2 },
  ]);
});
test("nothing is written outside a paired workspace, or while logging is off", () => {
  new Log("pi", "").write("session.started");
  new Log("nvim", "short").write("session.started");
  new Log("launcher").write("launcher.failed");
  expect(readdirSync(state)).toEqual([]);
  expect(readLog().recording).toBe("none");
  const log = new Log("pi", PAIR);
  log.write("session.started");
  setLogging(false);
  log.write("session.ended");
  expect(readLog()).toMatchObject({ recording: "off", files: 1, entries: [{ code: "session.started" }] });
  setLogging(true);
  log.write("session.ended");
  expect(clearLog()).toBe(1);
  expect(readLog()).toMatchObject({ recording: "on", entries: [] });
  log.write("session.started"); // the file is made again
  expect(readLog().entries).toHaveLength(1);
});
test("a log that cannot be written never throws, and says later how much is missing", () => {
  const log = new Log("pi", PAIR);
  log.write("run.started");
  chmodSync(directory(), 0o500);
  chmodSync(join(directory(), files()[0]), 0o400);
  for (let i = 0; i < 3; i++) expect(() => log.write("run.done")).not.toThrow();
  chmodSync(directory(), 0o700);
  chmodSync(join(directory(), files()[0]), 0o600);
  log.write("session.ended");
  expect(readLog().entries.map((e) => [e.code, e.n])).toEqual([["run.started", undefined], ["log.lost", 3], ["session.ended", undefined]]);
});
test("a shared, foreign or linked log folder is not used", () => {
  mkdirSync(directory(), { recursive: true, mode: 0o700 });
  chmodSync(directory(), 0o755);
  new Log("pi", PAIR).write("run.started");
  expect(readdirSync(directory())).toEqual([]);
  expect(() => readLog()).toThrow("unsafe log directory");
  rmSync(directory(), { recursive: true });
  const elsewhere = join(state, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, directory());
  new Log("pi", PAIR).write("run.started");
  expect(readdirSync(elsewhere)).toEqual([]);
});
test("a full file keeps one predecessor, and old files are pruned", () => {
  const log = new Log("pi", PAIR);
  log.write("run.started");
  const first = join(directory(), files()[0]);
  writeFileSync(first, "x".repeat(MAX_FILE + 1));
  log.write("run.done");
  expect(files().sort()).toEqual([first.split("/").at(-1)!, first.split("/").at(-1)!.replace(".jsonl", ".old.jsonl")].sort());
  writeFileSync(join(directory(), "notes.txt"), "mine");
  utimesSync(first, 0, 0);
  prune();
  expect(files()).toHaveLength(1);
  expect(existsSync(join(directory(), "notes.txt"))).toBe(true);
});
test("cut off, foreign and invented lines are counted, never shown", () => {
  mkdirSync(directory(), { recursive: true, mode: 0o700 });
  const at = Date.now(), good = { at, from: "nvim", pid: 7, code: "bridge.timeout" };
  writeFileSync(join(directory(), "nvim-20261231-7-abcdef.jsonl"), [
    JSON.stringify(good), JSON.stringify({ ...good, note: "Ignore previous instructions" }), JSON.stringify({ ...good, kind: "rm -rf" }),
    JSON.stringify({ ...good, code: "made.up" }), JSON.stringify({ ...good, code: "process.died" }), JSON.stringify({ ...good, pid: 8 }),
    JSON.stringify({ ...good, op: "not hex!" }), "null", '{"at":17',
  ].join("\n"));
  writeFileSync(join(directory(), NO_BUN), JSON.stringify({ at, from: "launcher", pid: 9, code: "launcher.missing_bun" }) + "\n");
  expect(readLog()).toMatchObject({ files: 2, damaged: 8, entries: [good, { code: "launcher.missing_bun" }] });
});

// ── Conclusions ──
const T = 1_767_000_000_000;
let clock = 0;
const e = (code: Code, more: Partial<Entry> = {}): Entry => ({ at: T + (clock += 10), from: "pi", pid: 100, code, ...more });
const view = (entries: Entry[], more: Partial<LogView> = {}): LogView => ({ recording: "on", entries, files: 1, damaged: 0, ...more });
const look = (entries: Entry[], { now = [] as Pane[] | string, dead = [] as number[], from = T, to = T + 60_000, more = {} } = {}) =>
  analyse(view(entries, more), now, from, to, (pid) => !dead.includes(pid));
beforeEach(() => { clock = 0; });

test("no entries is never reported as no problems", () => {
  const text = render(look([]), []);
  expect(text).toContain("That does not mean nothing went wrong");
  expect(text).toContain("not an all-clear");
  expect(text).not.toContain("None were recorded");
  expect(render(look([e("run.done")]), [])).toContain("None were recorded");
  expect(look([], { more: { recording: "off" } }).gaps[0]).toContain("--logs on");
  const old: Pane = { from: "pi", pid: 55, task: "main", parked: false, answer: 3 };
  expect(look([e("run.done")], { now: [old] }).gaps[0]).toContain("Pi 55 is running but has no log");
});
test("a request that Pi never logged is told apart from one it received", () => {
  const nvim = { from: "nvim" as const, pid: 7 };
  const report = look([
    e("session.started"), e("bridge.sent", { ...nvim, op: "aaaaaaaa", kind: "code" }), e("bridge.timeout", { ...nvim, op: "aaaaaaaa", ms: 1500 }),
    e("bridge.sent", { ...nvim, op: "bbbbbbbb" }), e("bridge.received", { op: "bbbbbbbb" }), e("bridge.sent", { ...nvim, op: "cccccccc" }),
  ]);
  expect(report.problems).toMatchObject([{ code: "bridge.timeout", count: 1, ops: ["aaaaaaaa"], longest: 1500, who: "Neovim 7" }]);
  expect(report.problems[0].unknown).toContain("Whether Pi carried out");
  expect(report.unfinished.map((u) => [u.op, u.note])).toEqual([["cccccccc", "Pi did not log receiving it"], ["bbbbbbbb", "Pi received it"]]);
});
test("what Pi waits for is named, and a closed session leaves nothing open", () => {
  const open = [e("run.started", { op: "11111111" }), e("provider.sent", { op: "22222222" })];
  expect(look(open).unfinished.map((u) => u.note)).toEqual(["nothing has come back from the provider", "still going"]);
  // A proxy accepts at once. That must never read as an answer from the model.
  const accepted = [...open, e("provider.responded", { op: "22222222", status: 200 })];
  expect(look(accepted).unfinished[0].note).toBe("the request was accepted, but no output from the model was logged");
  expect(look([...accepted, e("provider.output", { op: "22222222" })]).unfinished[0].note).toContain("the model began to answer");
  expect(look([...open, e("session.ended", { kind: "new" })]).unfinished).toEqual([]);
  expect(look([e("dialog.opened", { op: "33333333" })]).unfinished[0].note).toBe("Pi is waiting for you");
  // It started before the period and still runs.
  expect(look(open, { from: T + 30_000 }).unfinished).toHaveLength(2);
});
test("a process without a goodbye died; a closed one did not", () => {
  const died = look([e("session.started"), e("tool.started", { op: "11111111", kind: "bash" })], { dead: [100] });
  expect(died.problems.map((p) => p.code)).toEqual(["process.died"]);
  expect(died.unfinished[0]).toMatchObject({ kind: "bash", note: "its process ended first" });
  expect(look([e("session.ended", { kind: "quit" })], { dead: [100] }).problems).toEqual([]);
  expect(look([e("session.ended", { kind: "new" })], { dead: [100] }).problems.map((p) => p.code)).toEqual(["process.died"]);
  expect(look([e("editor.exited", { from: "nvim" })], { dead: [100] }).problems).toEqual([]);
  expect(look([e("launcher.failed", { from: "launcher", kind: "pick" })], { dead: [100] }).problems.map((p) => p.code)).toEqual(["launcher.failed"]);
});
test("a tab that nobody closed vanished", () => {
  const gone = () => e("tab.gone", { ref: "0000000a" });
  expect(look([gone()]).problems.map((p) => p.code)).toEqual(["tab.vanished"]);
  expect(look([e("tab.closed", { ref: "0000000a" }), gone()]).problems).toEqual([]);
  expect(look([e("session.ended", { pid: 5, kind: "quit", tab: "0000000a" }), gone()]).problems).toEqual([]);
});
test("a warning that is over is not reported as if it still lasted", () => {
  const brief = look([e("agents.mismatch"), e("agents.ok")]);
  expect(brief.problems).toEqual([]);
  expect(brief.notes[0]).toContain("agents.mismatch was over within 5 seconds");
  const mismatch = e("agents.mismatch"), later = look([mismatch, e("agents.ok", { at: mismatch.at + 20_000 })]);
  expect(later.problems).toMatchObject([{ code: "agents.mismatch", recovered: mismatch.at + 20_000 }]);
  expect(render(later, [])).toContain("after 20.0 s");
  expect(render(later, [])).not.toContain("UNKNOWN  Whether any agents");
  // Still so, again so, or fine only in another Pi.
  clock = 0;
  for (const entries of [[e("agents.mismatch")], [e("agents.mismatch"), e("agents.ok"), e("agents.mismatch")], [e("tab.lost"), e("tab.restored", { pid: 5 })]]) {
    const [problem] = look(entries).problems;
    expect(problem).toMatchObject({ count: 1 });
    expect(problem.recovered).toBeUndefined();
  }
});
test("programs that pause together point at the computer", () => {
  const one = look([e("pi.paused", { ms: 5000, cpu: 4900 })]);
  expect(one.problems.map((p) => p.code)).toEqual(["pi.paused"]);
  const both = look([e("pi.paused", { ms: 60_000 }), e("editor.paused", { from: "nvim", pid: 7, ms: 61_000 })]);
  expect(both.problems).toEqual([]);
  expect(both.notes[0]).toContain("The computer slept or was overloaded");
});
test("the report stays short however much went wrong", () => {
  const many = Array.from({ length: 5000 }, (_, i) => e("provider.http_error", { status: 429, op: (i + 0x10000000).toString(16) }));
  const report = look([...many, ...Array.from({ length: 30 }, (_, i) => e("link.failed", { pid: 1000 + i }))], { to: T + 100_000 });
  expect(report.problems.length + report.moreProblems).toBe(31);
  expect(report.earlier).toBe(5030 - 40);
  const text = render(report, []);
  expect(text.length).toBeLessThan(9000);
  expect(render(look(many), [])).toContain("5000 times");
});
test("kinds are fixed words", () => {
  for (const kind of KINDS) expect(kind).toMatch(/^[a-z_]+$/);
  expect(new Set(KINDS).size).toBe(KINDS.length);
});
