import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_DAYS, MAX_ROWS, type Activity } from "./activity.ts";
import { appendHistory, clearHistory, readHistory, setHistoryEnabled } from "./history-store.ts";
import { withLock } from "./lock.ts";

const DAY = 86_400_000,
  UNAVAILABLE = "source-first: history is unavailable",
  MODULE = join(import.meta.dir, "history-store.ts");
const saved = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME, TMUX: process.env.TMUX };
let root: string, state: string, home: string, database: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sf-history.")));
  state = join(root, "state");
  home = join(state, "source-first/history");
  database = join(home, "history.db");
  process.env.HOME = root;
  process.env.XDG_STATE_HOME = state;
  delete process.env.TMUX;
});
afterEach(() => {
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  rmSync(root, { recursive: true, force: true });
});

const event = (values: Partial<Activity> = {}): Activity => ({
  at: Date.now(),
  project: "demo-0123456789ab",
  task: "main",
  kind: "lead",
  state: "working",
  ...values,
});
const tasks = () => readHistory().rows.map((row) => row.task);
const mode = (path: string) => lstatSync(path).mode & 0o777;
function tamper(sql: string, path = database): void {
  const db = new Database(path);
  db.run(sql);
  db.close();
}
/** Neither reading nor appending may change what is there, or explain it. */
function refused(path = database): void {
  const before = readFileSync(path);
  expect(readHistory).toThrow(new Error(UNAVAILABLE));
  expect(() => appendHistory([event({ task: "refused" })])).not.toThrow();
  expect(readFileSync(path)).toEqual(before);
}
const worker = (code: string, env: Record<string, string> = { XDG_STATE_HOME: state }) =>
  Bun.spawn([process.execPath, "-e", `import * as history from ${JSON.stringify(MODULE)};${code}`], {
    env: { PATH: "/usr/bin:/bin", HOME: root, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });

test("absent history reads as empty and on, and nothing but a write creates it", () => {
  expect(readHistory()).toEqual({ enabled: true, rows: [] });
  clearHistory();
  setHistoryEnabled(true);
  appendHistory([]);
  expect(existsSync(state)).toBe(false);
});

test("rows round-trip without absent fields, newest observation then newest ID first", () => {
  const at = Date.now() - 1000;
  const check = event({
    at: at + 1,
    kind: "check",
    state: "passed",
    runner: "bun",
    ref: "ab".repeat(8),
    freshness: "matched",
    digest: "cd".repeat(32),
    count: 0,
    failed: 0,
  });
  appendHistory([event({ at, task: "first" }), check]);
  appendHistory([event({ at, task: "second" }), event({ at: at - 1, task: "older" })]);
  const { enabled, rows } = readHistory();
  expect(enabled).toBe(true);
  expect(rows).toEqual([
    { id: 2, ...check },
    { id: 3, ...event({ at, task: "second" }) },
    { id: 1, ...event({ at, task: "first" }) },
    { id: 4, ...event({ at: at - 1, task: "older" }) },
  ]);
  expect(Object.keys(rows[1])).not.toContain("session");
});

test("storage is owner-only whatever the umask, and leaves no sidecar", () => {
  const umask = process.umask(0);
  try {
    appendHistory([event()]);
    setHistoryEnabled(false);
  } finally {
    process.umask(umask);
  }
  expect(readdirSync(home).sort()).toEqual(["history.db", "lock", "off"]);
  expect(mode(home)).toBe(0o700);
  for (const name of readdirSync(home)) expect(mode(join(home, name))).toBe(0o600);
});

test("unrecognized events are dropped alone and their text never reaches the disk", () => {
  const secret = "PRIVATE /Users/someone/secret --token";
  appendHistory([
    event({ task: secret }),
    { ...event(), command: secret } as Activity,
    { ...event(), id: 7 } as Activity,
    null as never,
    event({ task: "kept" }),
  ]);
  expect(tasks()).toEqual(["kept"]);
  expect(readFileSync(database).includes("PRIVATE")).toBe(false);
  expect(() => appendHistory(null as never)).not.toThrow();
});

test("off survives, keeps rows readable and stops writes until turned on", () => {
  appendHistory([event({ task: "before" })]);
  setHistoryEnabled(false);
  setHistoryEnabled(false);
  appendHistory([event({ task: "private" })]);
  expect(readHistory()).toMatchObject({ enabled: false, rows: [{ task: "before" }] });
  clearHistory();
  expect(readHistory()).toEqual({ enabled: false, rows: [] });
  appendHistory([event()]);
  expect(existsSync(database)).toBe(false);
  setHistoryEnabled(true);
  appendHistory([event({ task: "after" })]);
  expect(readHistory()).toMatchObject({ enabled: true, rows: [{ task: "after" }] });
});

test("off can be chosen before anything is recorded, and an unusual marker is still off", () => {
  setHistoryEnabled(false);
  appendHistory([event()]);
  expect(readHistory()).toEqual({ enabled: false, rows: [] });
  setHistoryEnabled(true);
  symlinkSync(join(root, "missing"), join(home, "off"));
  appendHistory([event()]);
  expect(() => setHistoryEnabled(true)).toThrow(new Error(UNAVAILABLE));
  expect(lstatSync(join(home, "off")).isSymbolicLink()).toBe(true);
  expect(readHistory()).toEqual({ enabled: false, rows: [] });
});

test("clear erases the database and sidecars of any version and nothing else", () => {
  appendHistory([event()]);
  tamper("PRAGMA user_version = 99");
  for (const suffix of ["-journal", "-wal", "-shm"]) writeFileSync(database + suffix, "x", { mode: 0o600 });
  const neighbours = [join(home, "notes"), join(state, "source-first/tmux.sock"), join(root, "repository")];
  for (const path of neighbours) writeFileSync(path, "keep");
  clearHistory();
  expect(readdirSync(home).sort()).toEqual(["lock", "notes"]);
  for (const path of neighbours) expect(readFileSync(path, "utf8")).toBe("keep");
  expect(readHistory()).toEqual({ enabled: true, rows: [] });
  appendHistory([event({ task: "again" })]);
  expect(tasks()).toEqual(["again"]);
});

test("expired rows are hidden on read, then erased from the file by a write", () => {
  const now = Date.now(),
    clock = spyOn(Date, "now").mockReturnValue(now - MAX_DAYS * DAY);
  try {
    appendHistory([event({ at: now - MAX_DAYS * DAY - 1, task: "expired-task" })]);
    expect(tasks()).toEqual(["expired-task"]);
    clock.mockReturnValue(now);
    expect(tasks()).toEqual([]);
    expect(readFileSync(database).includes("expired-task")).toBe(true);
    appendHistory([
      event({ at: now - MAX_DAYS * DAY, task: "boundary" }),
      event({ at: now - MAX_DAYS * DAY - 1, task: "late" }),
      event({ at: now + 2 * DAY, task: "future" }),
    ]);
    expect(tasks()).toEqual(["boundary"]);
    expect(readFileSync(database).includes("expired-task")).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

test("only the newest rows by observation are kept", () => {
  const at = Date.now() - MAX_ROWS - 10;
  appendHistory(Array.from({ length: MAX_ROWS }, (_, index) => event({ at: at + index })));
  appendHistory([event({ at: at - 1, task: "too-old" }), event({ at: at + MAX_ROWS, task: "newest" })]);
  const { rows } = readHistory();
  expect(rows).toHaveLength(MAX_ROWS);
  expect(rows[0].task).toBe("newest");
  expect(rows.at(-1)!.at).toBe(at + 1);
  const db = new Database(database, { readonly: true });
  expect(db.query("SELECT count(*) AS count FROM activity").get()).toEqual({ count: MAX_ROWS });
  db.close();
});

test.each([
  ["a newer version", "PRAGMA user_version = 2"],
  ["another application", "PRAGMA application_id = 1"],
  ["an added trigger", "CREATE TRIGGER t AFTER INSERT ON activity BEGIN DELETE FROM activity; END"],
  ["an added column", "ALTER TABLE activity ADD COLUMN command TEXT"],
  ["another journal mode", "PRAGMA journal_mode = WAL"],
])("%s is refused unchanged", (_, sql) => {
  appendHistory([event()]);
  tamper(sql);
  const files = readdirSync(home).sort();
  refused();
  expect(readdirSync(home).sort()).toEqual(files);
});

test("foreign, truncated and oversized files are refused; an interrupted creation is not", () => {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(database, "", { mode: 0o600 });
  expect(readHistory()).toEqual({ enabled: true, rows: [] });
  appendHistory([event()]);
  expect(tasks()).toEqual(["main"]);
  const valid = readFileSync(database);
  for (const content of ["not a database", valid.subarray(0, 60), valid.subarray(0, 5000), Buffer.alloc(8192)]) {
    writeFileSync(database, content);
    refused();
  }
  writeFileSync(database, Buffer.concat([valid, Buffer.alloc(16 * 1024 * 1024)]));
  refused();
});

test("a malformed stored row makes history unavailable without quoting it", () => {
  for (const change of ["task = '/private/path'", "state = 'obeyed'", "at = 9223372036854775807", "ref = 'x;y'"]) {
    appendHistory([event()]);
    tamper(`UPDATE activity SET ${change}`);
    expect(readHistory).toThrow(new Error(UNAVAILABLE));
    clearHistory();
  }
});

test("linked, special and shared files are neither followed, opened nor erased", () => {
  appendHistory([event()]);
  const outside = join(root, "outside.db");
  writeFileSync(outside, readFileSync(database), { mode: 0o600 });
  for (const name of ["history.db", "history.db-journal", "history.db-wal", "history.db-shm", "lock"]) {
    const path = join(home, name);
    for (const plant of [
      () => symlinkSync(outside, path),
      () => symlinkSync(join(root, "missing"), path),
      () => linkSync(outside, path),
      () => expect(spawnSync("mkfifo", ["-m", "600", path]).status).toBe(0),
      () => mkdirSync(path, { mode: 0o700 }),
    ]) {
      const kept = existsSync(path) ? readFileSync(path) : undefined;
      rmSync(path, { recursive: true, force: true });
      plant();
      refused(outside);
      expect(clearHistory).toThrow(new Error(UNAVAILABLE));
      expect(lstatSync(path)).toBeDefined();
      rmSync(path, { recursive: true });
      if (kept) writeFileSync(path, kept, { mode: 0o600 });
    }
  }
  expect(existsSync(join(root, "missing"))).toBe(false);
  expect(tasks()).toEqual(["main"]);
  chmodSync(database, 0o644);
  refused();
});

test("linked or shared directories are refused", () => {
  appendHistory([event()]);
  chmodSync(home, 0o750);
  refused();
  expect(clearHistory).toThrow(new Error(UNAVAILABLE));
  expect(() => setHistoryEnabled(false)).toThrow(new Error(UNAVAILABLE));
  chmodSync(home, 0o700);
  chmodSync(join(state, "source-first"), 0o770);
  refused();
  chmodSync(join(state, "source-first"), 0o700);
  const linked = join(root, "linked");
  mkdirSync(join(linked, "source-first"), { recursive: true });
  symlinkSync(home, join(linked, "source-first/history"));
  process.env.XDG_STATE_HOME = linked;
  refused();
});

test("an unusable state directory is not an empty history", () => {
  writeFileSync(state, "a file");
  expect(readHistory).toThrow(new Error(UNAVAILABLE));
  expect(() => appendHistory([event()])).not.toThrow();
  rmSync(state);
  symlinkSync(join(root, "unmounted"), state);
  expect(readHistory).toThrow(new Error(UNAVAILABLE));
  appendHistory([event()]);
  expect(existsSync(join(root, "unmounted"))).toBe(false);
});

test("a held lock is given up on within a bounded wait", () => {
  appendHistory([event()]);
  withLock(join(home, "lock"), () => {
    for (const call of [
      () => appendHistory([event()]),
      () => expect(readHistory).toThrow(new Error(UNAVAILABLE)),
      () => expect(() => setHistoryEnabled(false)).toThrow(new Error(UNAVAILABLE)),
      () => expect(clearHistory).toThrow(new Error(UNAVAILABLE)),
    ]) {
      const started = performance.now();
      call();
      expect(performance.now() - started).toBeLessThan(1500);
    }
  });
  expect(readHistory()).toMatchObject({ enabled: true, rows: [{ task: "main" }] });
});

test("concurrent short-lived writers and readers lose nothing, including at creation", async () => {
  const writers = Array.from({ length: 8 }, (_, index) =>
    worker(
      `for (let i = 0; i < 10; i++) history.appendHistory([{ at: Date.now(), project: "demo-0123456789ab", task: "w${index}", kind: "lead", state: "working" }]);`,
    ),
  );
  const readers = Array.from({ length: 3 }, () =>
    worker(`for (let i = 0; i < 10; i++) { history.readHistory(); Bun.sleepSync(3); }`),
  );
  for (const child of [...writers, ...readers]) {
    expect(await new Response(child.stderr).text()).toBe("");
    expect(await child.exited).toBe(0);
  }
  const counts = Map.groupBy(tasks(), (task) => task);
  expect([...counts.values()].map((rows) => rows.length)).toEqual(Array(8).fill(10));
}, 20_000);

test("a transaction cut short on disk is rolled back by the next reader", async () => {
  appendHistory([event({ task: "durable" })]);
  const child = worker(
    `import { Database } from "bun:sqlite";
    const db = new Database(${JSON.stringify(database)});
    db.run("PRAGMA cache_size = 1");
    db.run("PRAGMA cache_spill = 1");
    db.run("BEGIN");
    db.run("UPDATE activity SET task = 'torn'");
    db.run("INSERT INTO activity (at, project, task, kind, state) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000) SELECT i, 'p', 'torn', 'lead', 'working' FROM n");
    process.kill(process.pid, "SIGKILL");`,
  );
  await child.exited;
  expect(readdirSync(home)).toContain("history.db-journal");
  expect(readFileSync(database).includes("torn")).toBe(true);
  expect(tasks()).toEqual(["durable"]);
  expect(readdirSync(home).sort()).toEqual(["history.db", "lock"]);
});

test("without XDG_STATE_HOME history belongs beneath HOME", async () => {
  const child = worker(`history.setHistoryEnabled(false);`, {});
  expect(await child.exited).toBe(0);
  expect(readdirSync(join(root, ".local/state/source-first/history")).sort()).toEqual(["lock", "off"]);
});

test("a killed writer leaves a readable history", async () => {
  appendHistory([event({ task: "durable" })]);
  for (let attempt = 0; attempt < 5; attempt++) {
    const child = worker(
      `console.log("ready"); while (true) history.appendHistory([{ at: Date.now(), project: "demo-0123456789ab", task: "main", kind: "lead", state: "working" }]);`,
    );
    await child.stdout.getReader().read();
    await Bun.sleep(15 + attempt * 7);
    child.kill("SIGKILL");
    await child.exited;
    expect(tasks()).toContain("durable");
  }
  appendHistory([event({ task: "after" })]);
  expect(tasks()).toContain("after");
}, 20_000);

test("turning off or clearing fences writers already running", async () => {
  const child = worker(
    `console.log("ready"); while (true) history.appendHistory([{ at: Date.now(), project: "demo-0123456789ab", task: "main", kind: "lead", state: "working" }]);`,
  );
  try {
    await child.stdout.getReader().read();
    await Bun.sleep(30);
    setHistoryEnabled(false);
    clearHistory();
    await Bun.sleep(50);
    expect(readHistory()).toEqual({ enabled: false, rows: [] });
    expect(readdirSync(home).sort()).toEqual(["lock", "off"]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, 20_000);
