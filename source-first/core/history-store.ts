/** Local, owner-only activity metadata. One short kernel lock covers every
 * access, so clearing and turning history off cannot race a write in flight.
 */
import { constants as sqlite, Database } from "bun:sqlite";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readSync, unlinkSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  isActivity,
  MAX_DAYS,
  MAX_ROWS,
  type Activity,
  type HistoryRow,
  type HistoryView,
} from "./activity.ts";
import { withLock } from "./lock.ts";
import { canonical } from "./system.ts";

const DAY = 86_400_000,
  LOCK_WAIT = 500, // milliseconds; a pane may be waiting for this call
  MAX_BYTES = 16 * 1024 * 1024; // far above MAX_ROWS of bounded metadata
const APPLICATION = 0x53664869, // "SfHi"
  VERSION = 1;
const COLUMNS = [
  "at",
  "project",
  "task",
  "kind",
  "state",
  "session",
  "entry",
  "ref",
  "count",
  "omitted",
  "failed",
  "tool",
  "runner",
  "freshness",
  "digest",
] as const satisfies readonly (keyof Activity)[];
const TABLE = `CREATE TABLE activity (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, project TEXT NOT NULL, task TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, session TEXT, entry TEXT, ref TEXT, count INTEGER, omitted INTEGER, failed INTEGER, tool TEXT, runner TEXT, freshness TEXT, digest TEXT) STRICT`;
const INDEX = `CREATE INDEX activity_at ON activity (at)`;
const SCHEMA = [TABLE, INDEX, "CREATE TABLE sqlite_sequence(name,seq)"].sort().join("\n");
const SIDECARS = ["history.db-journal", "history.db-wal", "history.db-shm"];

// Neither a path nor an SQLite message belongs in a caller's output.
const unavailable = () => new Error("source-first: history is unavailable");

function lstat(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function mkdir(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/** The checked history directory, or undefined when absent and not wanted. */
function directory(create: boolean): string | undefined {
  let path = canonical(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"));
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
  for (const [name, others] of [
    ["source-first", 0o022],
    ["history", 0o077],
  ] as const) {
    path = join(path, name);
    if (create) mkdir(path);
    const info = lstat(path);
    if (!info) return undefined;
    if (!info.isDirectory() || info.uid !== process.getuid!() || info.mode & others) throw unavailable();
  }
  return path;
}

/** Whether a file exists. Links and special files are never opened or erased. */
function present(path: string): boolean {
  const info = lstat(path);
  if (!info) return false;
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid!() || info.mode & 0o077)
    throw unavailable();
  return true;
}

function locked<T>(home: string, fn: () => T): T {
  const path = join(home, "lock"),
    deadline = performance.now() + LOCK_WAIT;
  present(path); // Opening a FIFO would block.
  while (true) {
    let entered = false;
    try {
      return withLock(
        path,
        () => {
          entered = true;
          return fn();
        },
        false,
      );
    } catch (error) {
      // Only a busy lock is worth another attempt; a failed open has a code.
      if (entered || (error as NodeJS.ErrnoException).code || performance.now() >= deadline) throw error;
    }
    Bun.sleepSync(1 + Math.random() * 4);
  }
}

// The marker outlives every schema. Anything at its path means off.
const enabled = (home: string) => !lstat(join(home, "off"));

/** Check the header before SQLite can recover, convert or change the file. */
function recognize(path: string): void {
  const header = Buffer.alloc(100),
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let size: number;
  try {
    size = readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (!size) return; // Interrupted before its first write.
  if (
    size !== header.length ||
    header.toString("latin1", 0, 16) !== "SQLite format 3\0" ||
    header[18] !== 1 || // rollback journal, not WAL
    header[19] !== 1 ||
    header.readUInt32BE(60) !== VERSION ||
    header.readUInt32BE(68) !== APPLICATION ||
    lstatSync(path).size > MAX_BYTES
  )
    throw unavailable();
}

/** Run with the lock held and an existing, safe database file. */
function withDatabase<T>(home: string, fn: (db: Database, empty: boolean) => T): T {
  const path = join(home, "history.db");
  for (const name of SIDECARS) present(join(home, name));
  recognize(path);
  const db = new Database(path, sqlite.SQLITE_OPEN_READWRITE | sqlite.SQLITE_OPEN_NOFOLLOW);
  try {
    db.run("PRAGMA busy_timeout = 100");
    db.run("PRAGMA trusted_schema = OFF");
    db.run("PRAGMA temp_store = MEMORY");
    db.run("PRAGMA secure_delete = ON");
    // An exact match also leaves no room for a trigger or view.
    const schema = db.query("SELECT sql FROM sqlite_schema LIMIT 9").values().flat().sort().join("\n");
    if (schema && schema !== SCHEMA) throw unavailable();
    return fn(db, !schema);
  } finally {
    db.close();
  }
}

/** Best effort: recording must never disturb the work it observes. */
export function appendHistory(events: Activity[]): void {
  try {
    const now = Date.now(),
      oldest = now - MAX_DAYS * DAY;
    // A far-future time would outlive the retention period.
    const rows = events.filter((event) => isActivity(event) && event.at >= oldest && event.at <= now + DAY);
    if (!rows.length) return;
    const home = directory(true)!;
    locked(home, () => {
      if (!enabled(home)) return;
      const path = join(home, "history.db");
      // SQLite gives its sidecars the mode of this file.
      if (!present(path))
        closeSync(
          openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600),
        );
      withDatabase(home, (db, empty) => {
        db.transaction(() => {
          if (empty) {
            db.run(`PRAGMA application_id = ${APPLICATION}`);
            db.run(`PRAGMA user_version = ${VERSION}`);
            db.run(TABLE);
            db.run(INDEX);
          }
          const insert = db.query(
            `INSERT INTO activity (${COLUMNS.join()}) VALUES (${COLUMNS.map(() => "?").join()})`,
          );
          for (const row of rows) insert.run(...COLUMNS.map((name) => row[name] ?? null));
          db.query("DELETE FROM activity WHERE at < ?").run(oldest);
          db.query(
            "DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?)",
          ).run(MAX_ROWS);
        }).immediate();
      });
    });
  } catch {
    /* Unsafe, busy, full or unknown storage loses observations, nothing else. */
  }
}

/** Throws when stored history cannot be trusted; that is not an empty history. */
export function readHistory(): HistoryView {
  try {
    const home = directory(false);
    if (!home) return { enabled: true, rows: [] };
    if (!present(join(home, "history.db"))) return { enabled: enabled(home), rows: [] };
    return locked(home, () => {
      const view: HistoryView = { enabled: enabled(home), rows: [] };
      if (!present(join(home, "history.db"))) return view; // cleared meanwhile
      return withDatabase(home, (db, empty) => {
        if (empty) return view;
        const stored = db
          .query(`SELECT id, ${COLUMNS.join()} FROM activity WHERE at >= ? ORDER BY at DESC, id DESC LIMIT ?`)
          .all(Date.now() - MAX_DAYS * DAY, MAX_ROWS) as Record<string, unknown>[];
        view.rows = stored.map(({ id, ...columns }): HistoryRow => {
          const event: unknown = Object.fromEntries(
            Object.entries(columns).filter(([, value]) => value !== null),
          );
          if (!Number.isSafeInteger(id) || !isActivity(event)) throw unavailable();
          return { id: id as number, ...event };
        });
        return view;
      });
    });
  } catch {
    throw unavailable();
  }
}

/** Off keeps earlier rows readable. Once this returns, no write is in flight. */
export function setHistoryEnabled(enabled: boolean): void {
  try {
    const home = directory(!enabled);
    if (!home) return; // on by default
    locked(home, () => {
      const path = join(home, "off"),
        marked = lstat(path) !== undefined;
      if (enabled && marked && present(path)) unlinkSync(path);
      if (!enabled && !marked)
        closeSync(
          openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600),
        );
    });
  } catch {
    throw unavailable();
  }
}

/** Erase recorded history of any version. The lock and an off choice stay. */
export function clearHistory(): void {
  try {
    const home = directory(false);
    if (!home) return;
    locked(home, () => {
      // Sidecars first: a stale journal must never meet a new database.
      const found = [...SIDECARS, "history.db"].map((name) => join(home, name)).filter(present);
      for (const path of found) unlinkSync(path);
    });
  } catch {
    throw unavailable();
  }
}
