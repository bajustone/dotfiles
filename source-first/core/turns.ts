/** Private Git trees: the checkout before a message, or a retained review checkpoint.
 * Never write the repository's index, objects, refs, locks, hooks or filters.
 */
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { withLockAsync } from "./lock.ts";
import { fsdecode, limitFiles } from "./turns-private.ts";
import { parse, remember } from "./worktrees.ts";

const LARGE = 2 * 1024 * 1024,
  MANY = 5000,
  TOTAL = 16 * 1024 * 1024;
const MAX_REVIEW = 256 * 1024 * 1024,
  WAIT = 1.5,
  KEPT = 14 * 86400;
const QUIET = [
  "core.fsmonitor=false",
  "core.untrackedCache=false",
  "core.splitIndex=false",
  "core.hooksPath=/dev/null",
  "core.safecrlf=false",
  "core.looseCompression=0",
  "core.quotePath=false",
];
const now = () => Date.now() / 1000;
const numeric = (name: string) => /^[0-9]+$/.test(name);
function deadlineValue(value: string): number {
  const text = value.trim(),
    digits = "[0-9](?:_?[0-9])*";
  if (
    !new RegExp(
      `^[+-]?(?:(?:${digits}(?:\\.(?:${digits})?)?|\\.${digits})(?:e[+-]?${digits})?|inf(?:inity)?|nan)$`,
      "i",
    ).test(text)
  )
    throw new Error();
  const normal = text.replaceAll("_", "").toLowerCase();
  if (/^[+-]?nan$/.test(normal)) return Infinity; // Python min(now + WAIT, nan) retains the finite deadline.
  if (/^[+-]?inf(?:inity)?$/.test(normal)) return normal.startsWith("-") ? -Infinity : Infinity;
  return Number(normal);
}
const snapshotID = () =>
  (BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)).toString().padStart(20, "0");
const mkdir = (path: string) => mkdirSync(path, { recursive: true, mode: 0o700 });
const remove = (path: string) => rmSync(path, { recursive: true, force: true });
const split = (raw: Buffer, separator = 0): Buffer[] => {
  const fields: Buffer[] = [];
  let start = 0,
    end: number;
  while ((end = raw.indexOf(separator, start)) !== -1) {
    fields.push(raw.subarray(start, end));
    start = end + 1;
  }
  fields.push(raw.subarray(start));
  return fields;
};
interface Left {
  large: string[];
  nested: string[];
  many: boolean;
}
interface Mark {
  id: string;
  at: number;
  root: string;
  tree: string;
  left: Left;
}
interface ChangedFile {
  status: string;
  path: Buffer;
  old: Buffer | null;
  modes: [string, string];
  oids: [string, string];
  kind?: "submodule" | "same" | "missing" | "large" | "text" | "binary";
  texts?: Buffer[];
  staged_only?: boolean;
}
interface Running {
  finish: Promise<Buffer>;
}

class Checkout {
  cwd = process.cwd();
  root = "";
  index = "";
  objects = "";
  options = QUIET.flatMap((option) => ["-c", option]);
  env: Record<string, string> = {};
  constructor(
    readonly deadline: number,
    readonly children: Set<Bun.Subprocess>,
  ) {
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined && (!key.startsWith("GIT_") || key.startsWith("GIT_CONFIG_")))
        this.env[key] = value;
    Object.assign(this.env, {
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_LITERAL_PATHSPECS: "1",
    });
  }
  async init(): Promise<this> {
    const filters = this.start(["config", "--name-only", "-z", "--get-regexp", "^filter\\."], 1);
    const paths = fsdecode(
      await this.git(["rev-parse", "--show-toplevel", "--git-path", "index", "--git-path", "objects"]),
    ).split("\n");
    if (paths.length !== 4 || !paths[0]) throw new Error();
    for (const name of new Set(
      split(await filters.finish)
        .filter((key) => key.length)
        .map((key) => {
          const name = fsdecode(key);
          return name.slice(0, name.lastIndexOf("."));
        }),
    ))
      for (const setting of ["clean=", "process=", "required=false"])
        this.options.push("-c", name + "." + setting);
    this.index = resolve(this.cwd, paths[1]);
    this.objects = resolve(this.cwd, paths[2]);
    this.root = this.cwd = paths[0];
    return this;
  }
  start(args: string[], allowed = 0, data?: Buffer): Running {
    const process = Bun.spawn(["git", "--no-optional-locks", "--no-replace-objects", ...this.options, ...args], {
      cwd: this.cwd,
      env: this.env,
      stdin: data ?? "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: Math.max(1, Math.ceil((this.deadline - now()) * 1000)),
      killSignal: "SIGKILL",
    });
    this.children.add(process);
    const finish = (async () => {
      try {
        const [raw, code] = await Promise.all([new Response(process.stdout).arrayBuffer(), process.exited]);
        if ((code !== 0 && code !== allowed) || process.signalCode) throw new Error();
        return Buffer.from(raw);
      } catch (error) {
        process.kill("SIGKILL");
        await process.exited;
        throw error;
      } finally {
        this.children.delete(process);
      }
    })();
    // Some independent reads run alongside Git; observe early failure until joined.
    void finish.catch(() => {});
    return { finish };
  }
  git(args: string[], allowed = 0, data?: Buffer): Promise<Buffer> {
    return this.start(args, allowed, data).finish;
  }
  use(directory: string, ...alternates: string[]): void {
    mkdirSync(join(directory, "objects"));
    Object.assign(this.env, {
      GIT_INDEX_FILE: join(directory, "index"),
      GIT_OBJECT_DIRECTORY: join(directory, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [this.objects, ...alternates]
        .map((path) => '"' + path.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"')
        .join(":"),
    });
    try {
      const info = statSync(this.index);
      copyFileSync(this.index, join(directory, "index"));
      // Do not make the private index younger: racy, same-size edits must be read.
      utimesSync(join(directory, "index"), info.atime, info.mtime);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async snapshot(untracked = true, strict = false): Promise<[string, Left]> {
    const left: Left = { large: [], nested: [], many: !untracked };
    const others = untracked ? this.start(["ls-files", "--others", "--exclude-standard", "-z"]) : null;
    const pack = ["-c", "core.bigFileThreshold=1"];
    await this.git([...pack, "add", "-u", "--ignore-errors"], strict ? 0 : 1);
    let paths = others ? split(await others.finish).slice(0, -1) : [];
    if (paths.length > MANY) {
      paths = [];
      left.many = true;
    }
    const wanted: Buffer[] = [];
    for (const path of paths) {
      if (path.at(-1) === 47) {
        left.nested.push(fsdecode(path));
        continue;
      }
      const full = this.full(path);
      try {
        const info = lstatSync(full);
        if (info.isFile() && info.size > LARGE) left.large.push(fsdecode(path));
        else if (info.isSymbolicLink() || (info.isFile() && (strict || readable(full)))) wanted.push(path);
      } catch (error) {
        if (strict) throw error;
      }
    }
    if (wanted.length)
      await this.git(
        [...pack, "update-index", "--add", "--remove", "--replace", "-z", "--stdin"],
        0,
        Buffer.concat(wanted.flatMap((path) => [path, Buffer.from([0])])),
      );
    return [(await this.git(["write-tree", "--missing-ok"])).toString().trim(), left];
  }
  full(path: Buffer): Buffer {
    return Buffer.concat([Buffer.from(this.root + "/"), path]);
  }
  async head(): Promise<string> {
    const tree = await this.git(["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], 1);
    return (tree.length ? tree : await this.git(["hash-object", "-t", "tree", "--stdin"], 0, Buffer.alloc(0)))
      .toString()
      .trim();
  }
  static paths(raw: Buffer): ChangedFile[] {
    const fields = split(raw),
      files: ChangedFile[] = [];
    for (let i = 0; i + 1 < fields.length; ) {
      const [oldMode, mode, oldOID, oid, status] = fields[i].toString().replace(/^:/, "").split(" ");
      const renamed = status[0] === "R" || status[0] === "C";
      files.push({
        status: status[0],
        path: fields[i + (renamed ? 2 : 1)],
        old: renamed ? fields[i + 1] : null,
        modes: [oldMode, mode],
        oids: [oldOID, oid],
      });
      i += renamed ? 3 : 2;
    }
    return files;
  }
  async compare(before: string, after: string, left?: Left): Promise<ChangedFile[]> {
    const files = Checkout.paths(
      await this.git(["diff-tree", "-r", "-z", "-M", "--raw", "--no-abbrev", "--no-ext-diff", before, after]),
    );
    return left ? files.filter((file) => this.known(file, left)) : files;
  }
  async staged(head: string): Promise<ChangedFile[]> {
    return Checkout.paths(
      await this.git([
        "diff-index",
        "--cached",
        "-z",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--no-ext-diff",
        head,
      ]),
    );
  }
  known(file: ChangedFile, left: Left): boolean {
    const there = (path: Buffer) => {
      try {
        return !lstatSync(this.full(path)).isDirectory();
      } catch {
        return false;
      }
    };
    if (file.old && there(file.old))
      Object.assign(file, {
        status: "A",
        old: null,
        modes: ["000000", file.modes[1]],
        oids: ["0".repeat(file.oids[0].length), file.oids[1]],
      });
    if ("AR".includes(file.status) && left.large.includes(fsdecode(file.path))) {
      if (!file.old) return false;
      Object.assign(file, {
        status: "D",
        path: file.old,
        old: null,
        modes: [file.modes[0], "000000"],
        oids: [file.oids[0], "0".repeat(file.oids[1].length)],
      });
    }
    return file.status !== "D" || !there(file.path);
  }
  async texts(files: ChangedFile[]): Promise<void> {
    const wanted = new Set(
      files.flatMap((file) => file.oids.filter((_, i) => !["000000", "160000"].includes(file.modes[i]))),
    );
    const listed = wanted.size
      ? (await this.git(["cat-file", "--batch-check"], 0, Buffer.from([...wanted].join("\n") + "\n")))
          .toString()
          .split("\n")
      : [];
    const sizes = new Map<string, number>();
    for (const line of listed) {
      const row = line.split(" ");
      if (row.length === 3 && row[1] === "blob") sizes.set(row[0], Number(row[2]));
    }
    let room = TOTAL;
    const chosen = new Set<string>();
    for (const file of files) {
      const oids = file.oids.filter((oid) => /[^0]/.test(oid));
      const size = oids.reduce((sum, oid) => sum + (sizes.get(oid) ?? 0), 0);
      if (file.modes.includes("160000")) file.kind = "submodule";
      else if (file.oids[0] === file.oids[1] && !file.old) file.kind = "same";
      else if (oids.some((oid) => !sizes.has(oid))) file.kind = "missing";
      else if (oids.some((oid) => sizes.get(oid)! > LARGE) || size > room) file.kind = "large";
      else {
        file.kind = "text";
        room -= size;
        for (const oid of oids) chosen.add(oid);
      }
    }
    const raw = chosen.size
      ? await this.git(["cat-file", "--batch"], 0, Buffer.from([...chosen].join("\n") + "\n"))
      : Buffer.alloc(0);
    const found = new Map<string, Buffer>();
    let at = 0;
    for (const oid of chosen) {
      const start = raw.indexOf(10, at) + 1;
      if (!start || start + sizes.get(oid)! >= raw.length) throw new Error();
      at = start + sizes.get(oid)! + 1;
      found.set(oid, raw.subarray(start, at - 1));
    }
    for (const file of files)
      if (file.kind === "text") {
        file.texts = file.oids.map((oid) => found.get(oid) ?? Buffer.alloc(0));
        if (file.texts.some((text) => text.subarray(0, 8000).includes(0))) file.kind = "binary";
      }
  }
}
function readable(path: Buffer): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
function publish(path: string, value: unknown): void {
  const parent = resolve(path, ".."),
    directory = mkdtempSync(join(parent, "new-"));
  try {
    const file = join(directory, "value");
    writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    renameSync(file, path);
  } finally {
    remove(directory);
  }
}
function marked(home: string | null, root: string): Mark | null {
  if (!home) return null;
  try {
    const mark: unknown = JSON.parse(readFileSync(join(home, "mark"), "utf8"));
    if (!mark || typeof mark !== "object") return null;
    const m = mark as Mark;
    if (
      m.root === root &&
      typeof m.id === "string" &&
      numeric(m.id) &&
      typeof m.at === "number" &&
      Number.isFinite(m.at) &&
      typeof m.tree === "string" &&
      /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(m.tree) &&
      m.left &&
      Array.isArray(m.left.large) &&
      m.left.large.every((x) => typeof x === "string") &&
      Array.isArray(m.left.nested) &&
      m.left.nested.every((x) => typeof x === "string") &&
      typeof m.left.many === "boolean" &&
      statSync(join(home, m.id, "objects")).isDirectory()
    )
      return m;
  } catch {
    /* Absent, unreadable or malformed is not a usable baseline. */
  }
  return null;
}

class Turns {
  readonly turns = join(
    resolve(process.env.XDG_STATE_HOME || join(homedir(), ".local/state")),
    "source-first/turns",
  );
  readonly home = /^[0-9a-f]{32}$/.test(process.env.SOURCE_FIRST_PAIR ?? "")
    ? join(this.turns, process.env.SOURCE_FIRST_PAIR!)
    : null;
  readonly children = new Set<Bun.Subprocess>();
  readonly temporary = new Set<string>();
  checkout(deadline = now() + 20): Promise<Checkout> {
    return new Checkout(deadline, this.children).init();
  }
  reviewHome(root: string): string {
    return join(this.turns, "../reviews", createHash("sha256").update(root).digest("hex"));
  }
  async cleanup(): Promise<void> {
    for (const child of this.children) child.kill("SIGKILL");
    await Promise.all([...this.children].map((child) => child.exited));
    for (const directory of this.temporary) remove(directory);
  }
  async reading<T>(checkout: Checkout, home: string | null, mark: Mark | null, fn: () => Promise<T>): Promise<T> {
    mkdir(this.turns);
    const directory = mkdtempSync(join(this.turns, "view-"));
    this.temporary.add(directory);
    try {
      checkout.use(directory, ...(mark ? [join(home!, mark.id, "objects")] : []));
      return await fn();
    } finally {
      remove(directory);
      this.temporary.delete(directory);
    }
  }
  async record(deadline: number): Promise<void> {
    const home = this.home!;
    mkdir(this.turns);
    mkdir(home);
    for (const name of ["mark", "changed", "worktrees"]) {
      try {
        unlinkSync(join(home, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const checkout = await this.checkout(deadline);
    const older = readdirSync(home).filter(numeric).sort();
    const at = now(),
      id = snapshotID(),
      directory = join(home, id);
    // Where every worktree was, to tell later which ones changed. The mark does not depend on it.
    const others = checkout.git(["worktree", "list", "--porcelain", "-z"]).then((raw) => remember(home, at, parse(raw.toString()))).catch(() => {});
    mkdirSync(directory, { mode: 0o700 });
    this.temporary.add(directory);
    try {
      checkout.use(directory);
      const [tree, left] = await checkout.snapshot();
      if (now() > deadline) throw new Error();
      publish(join(home, "mark"), { id, at, root: checkout.root, tree, left });
      await others;
      this.temporary.delete(directory);
    } catch (error) {
      remove(directory);
      this.temporary.delete(directory);
      throw error;
    }
    for (const name of older.slice(0, -1)) remove(join(home, name));
  }
  async checkpoint(source: string, previous: string) {
    const checkout = await this.checkout(),
      review = this.reviewHome(checkout.root);
    mkdir(review);
    return withLockAsync(
      join(review, "lock"),
      async () => {
        const current = marked(review, checkout.root);
        if ((!current && existsSync(join(review, "mark"))) || previous !== (current?.id ?? "-"))
          throw new Error();
        let mark = source === "disk" ? null : marked(this.home, checkout.root);
        if (source !== "disk" && (!mark || mark.id !== source)) throw new Error();
        for (const name of readdirSync(review))
          if (numeric(name) && name !== previous) remove(join(review, name));
        const id = snapshotID(),
          directory = join(review, id);
        mkdirSync(directory, { mode: 0o700 });
        this.temporary.add(directory);
        try {
          const baseline = await this.reading(checkout, this.home, mark, async () => {
            if (!mark) {
              const at = now(),
                [tree, left] = await checkout.snapshot(true, true);
              mark = { id, at, root: checkout.root, tree, left };
            }
            const pack = join(directory, "objects/pack");
            mkdir(pack);
            await checkout.git(
              ["pack-objects", "--revs", "--window=0", "--threads=1", "--max-pack-size=0", join(pack, "pack")],
              0,
              Buffer.from(mark.tree + "\n"),
            );
            if (
              readdirSync(pack).reduce((size, name) => size + statSync(join(pack, name)).size, 0) > MAX_REVIEW ||
              now() > checkout.deadline
            )
              throw new Error();
            return mark;
          });
          publish(join(review, "mark"), { ...baseline, id });
          this.temporary.delete(directory);
        } catch (error) {
          remove(directory);
          this.temporary.delete(directory);
          throw error;
        }
        if (current) remove(join(review, previous));
        return { root: checkout.root, id, at: Date.now() };
      },
      false,
    );
  }
  async since(checkout: Checkout, mark: Mark): Promise<[ChangedFile[], Left]> {
    const [after, left] = await checkout.snapshot(!mark.left.many);
    for (const key of ["large", "nested"] as const)
      left[key] = [...new Set([...left[key], ...mark.left[key]])].sort();
    return [await checkout.compare(mark.tree, after, mark.left), left];
  }
  async count(): Promise<void> {
    const home = this.home;
    if (!home || !existsSync(join(home, "mark"))) return;
    const checkout = await this.checkout(),
      mark = marked(home, checkout.root);
    if (!mark) return;
    const [files] = await this.reading(checkout, home, mark, () => this.since(checkout, mark));
    if (JSON.stringify(marked(home, checkout.root)) === JSON.stringify(mark)) {
      publish(join(home, "changed"), files.length);
      await new Promise<void>((resolve, reject) =>
        process.stdout.write(String(files.length) + "\n", (error) => (error ? reject(error) : resolve())),
      );
    }
    for (const name of readdirSync(this.turns)) {
      const entry = join(this.turns, name);
      try {
        if (entry !== home && statSync(entry).mtimeMs / 1000 < now() - KEPT) remove(entry);
      } catch {
        /* Concurrent expiry is harmless. */
      }
    }
  }
  /** commit: compare with that one instead, for another worktree and what its branch added. */
  async changes(requested?: string, commit?: string): Promise<void> {
    const checkout = await this.checkout(),
      asked = marked(this.home, checkout.root);
    const directory = this.reviewHome(checkout.root),
      review = marked(directory, checkout.root);
    let scope = requested || (review ? "review" : "asked");
    const home = scope === "review" ? directory : this.home;
    const mark = scope === "review" ? review : scope === "asked" ? asked : null;
    const result = await this.reading(checkout, home, mark, async () => {
      const conflicts = new Set(
        split(await checkout.git(["ls-files", "--unmerged", "-z"])).map((row) =>
          row.subarray(row.indexOf(9) + 1).toString("hex"),
        ),
      );
      let files: ChangedFile[], left: Left;
      if (mark) [files, left] = await this.since(checkout, mark);
      else if (commit) {
        const before = (await checkout.git(["rev-parse", "--verify", "--quiet", commit + "^{tree}"])).toString().trim();
        const [after, omitted] = await checkout.snapshot();
        left = omitted;
        files = await checkout.compare(before, after);
      }
      else {
        scope = "all";
        const head = await checkout.head(),
          staged = await checkout.staged(head);
        const [after, omitted] = await checkout.snapshot();
        left = omitted;
        files = await checkout.compare(head, after);
        const onDisk = new Set(files.flatMap((file) => [file.path.toString("hex"), file.old?.toString("hex")]));
        for (const file of staged)
          if (!onDisk.has(file.path.toString("hex")) && file.status !== "U") {
            file.staged_only = true;
            files.push(file);
          }
        files.sort((a, b) => Buffer.compare(a.path, b.path));
      }
      await checkout.texts(files);
      return { files, left, conflicts };
    });
    const body: Buffer[] = [];
    let end = 0;
    const put = (data: Buffer): [number, number] => {
      body.push(data);
      const start = end;
      end += data.length;
      return [start, data.length];
    };
    const { files, left, conflicts } = result;
    const head = {
      scope,
      at: mark?.at ?? asked?.at ?? null,
      asked: asked?.id ?? null,
      review: review?.id ?? null,
      left: { large: left.large.length, nested: left.nested.length, many: left.many },
      files: files.map((file) => ({
        status: file.status,
        kind: file.kind,
        modes: file.modes,
        path: put(file.path),
        old: file.old ? put(file.old) : null,
        oids: file.oids.map((oid) => oid.slice(0, 9)),
        conflict: conflicts.has(file.path.toString("hex")),
        staged_only: file.staged_only ?? false,
        texts: file.kind === "text" ? file.texts!.map(put) : null,
      })),
    };
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(Buffer.concat([Buffer.from(JSON.stringify(head) + "\n"), ...body]), (error) =>
        error ? reject(error) : resolve(),
      ),
    );
  }
}

export async function main(args: string[]): Promise<void> {
  const turns = new Turns();
  const terminate = () => {
    void turns.cleanup().finally(() => process.exit(1));
  };
  const outputError = () => {}; // write callbacks report errors; do not emit an uncaught EPIPE.
  process.stdout.on("error", outputError);
  process.on("SIGTERM", terminate);
  try {
    if (args[0] === "mark" && turns.home) {
      const deadline = args.length > 1 ? deadlineValue(args[1]) : Infinity;
      await turns.record(Math.min(now() + WAIT, deadline));
    } else if (args.length === 1 && args[0] === "count") await turns.count();
    else if (args.length === 3 && args[0] === "checkpoint") {
      const restore = limitFiles(MAX_REVIEW);
      let saved;
      try {
        saved = await turns.checkpoint(args[1], args[2]);
      } finally {
        restore();
      }
      // Only published checkpoints enter history. The transaction is over:
      // even an unusable history store cannot undo it or report a false failure.
      if (turns.home) {
        try {
          const { record } = await import("./history.ts");
          record(saved.root, [{ at: saved.at, kind: "review", state: args[1] === "disk" ? "saved" : "pinned", ref: saved.id }]);
        } catch { /* Optional metadata, not part of the Git checkpoint. */ }
      }
    } else if (args[0] === "changes" && args[1] === "commit") {
      if (!/^[0-9a-f]{40,64}$/.test(args[2] ?? "")) throw new Error();
      await turns.changes("commit", args[2]);
    } else if (args[0] === "changes") await turns.changes(args[1]);
    else throw new Error();
  } catch {
    throw new Error("no snapshot of this checkout");
  } finally {
    await turns.cleanup();
    process.off("SIGTERM", terminate);
    process.stdout.off("error", outputError);
  }
}
