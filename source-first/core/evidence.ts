import { createHash } from "node:crypto";
import { closeSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  children,
  directory,
  DIRECTORY,
  enterRoot,
  kind,
  linkAt,
  openRoot,
  readAt,
  REGULAR,
  same,
  splitPath,
  statAt,
  SYMLINK,
} from "./evidence-posix.ts";

// Hash raw worktree bytes, never source text, filtered diffs, or Git's stat
// cache. This is not an atomic snapshot of concurrent writers. The payload
// budget sums staged blobs and differing raw worktree/untracked bytes.
const LIMIT = 32n * 1024n * 1024n;
function unavailable(): never {
  throw new Error("checkout evidence unavailable");
}
const bytes = (text: string) => Buffer.from(text);
const nul = Buffer.from([0]);
const empty = Buffer.alloc(0);
function split(buffer: Buffer, separator: number): Buffer[] {
  const result: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === separator) {
      result.push(buffer.subarray(start, i));
      start = i + 1;
    }
  }
  result.push(buffer.subarray(start));
  return result;
}
function rows(buffer: Buffer): Buffer[] {
  if (buffer.length && buffer.at(-1) !== 0) unavailable();
  return split(buffer, 0).slice(0, -1);
}
function join(fields: Buffer[], delimiter: Buffer): Buffer {
  return Buffer.concat(fields.flatMap((field, i) => (i ? [delimiter, field] : [field])));
}
const key = (path: Buffer) => path.toString("hex");

class Checkout {
  private readonly env: NodeJS.ProcessEnv;
  private readonly root: Buffer;
  private readonly algorithm: "sha1" | "sha256";
  private used = 0n;
  private readonly digest = createHash("sha256");

  constructor() {
    this.env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    Object.assign(this.env, { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" });
    if (!this.git(["rev-parse", "--is-inside-work-tree"]).equals(bytes("true\n"))) unavailable();
    const top = this.git(["rev-parse", "--show-toplevel"]);
    if (top.at(-1) !== 10) unavailable();
    this.root = realpathSync.native(top.subarray(0, -1), { encoding: "buffer" });
    // fchdir preserves non-UTF-8 checkout names without lossy JS strings.
    enterRoot(this.root);
    const settings = this.git(
      [
        "config",
        "--get-regexp",
        "^(extensions\\.partialclone|remote\\..*\\.promisor|core\\.sparsecheckout|index\\.sparse)$",
      ],
      true,
    );
    for (const line of settings.toString("ascii").trim().split("\n").filter(Boolean)) {
      if (!["false", "0"].includes(line.slice(line.lastIndexOf(" ") + 1).toLowerCase())) unavailable();
    }
    const algorithm = this.git(["rev-parse", "--show-object-format"]).toString("ascii").trim();
    if (algorithm !== "sha1" && algorithm !== "sha256") unavailable();
    this.algorithm = algorithm;
  }

  private git(args: string[], missing = false, input?: Buffer): Buffer {
    const result = spawnSync(
      "git",
      [
        "--no-optional-locks",
        "--no-replace-objects",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        ...args,
      ],
      {
        env: this.env,
        input,
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 30_000,
        killSignal: "SIGKILL",
        // Bound metadata output as well as payloads. Never accept partial output.
        maxBuffer: 128 * 1024 * 1024,
      },
    );
    if (result.error || (result.status !== 0 && !(missing && result.status === 1))) unavailable();
    return result.stdout;
  }

  private head(): Buffer {
    const oid = this.git(["rev-parse", "--verify", "--quiet", "HEAD"], true).toString("ascii").trim();
    if (oid) {
      if (
        !new RegExp(`^[0-9a-f]{${this.algorithm === "sha1" ? 40 : 64}}$`).test(oid) ||
        !this.git(["cat-file", "-t", oid]).equals(bytes("commit\n"))
      )
        unavailable();
      return bytes(oid);
    }
    const rawRef = this.git(["symbolic-ref", "--quiet", "HEAD"]);
    if (rawRef.at(-1) !== 10) unavailable();
    const ref = new TextDecoder("utf-8", { fatal: true }).decode(rawRef.subarray(0, -1));
    if (!ref.startsWith("refs/heads/") || this.git(["rev-parse", "--verify", "--quiet", ref], true).length)
      unavailable();
    return bytes("unborn:" + ref);
  }

  private add(...fields: Buffer[]): void {
    for (const field of fields) {
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(field.length));
      this.digest.update(length).update(field);
    }
  }

  private charge(size: bigint): void {
    this.used += size;
    if (size < 0n || this.used > LIMIT) unavailable();
  }

  private listing(): [Buffer, Buffer] {
    const index = this.git(["ls-files", "--stage", "-v", "-z", "--full-name"]);
    const tracked = new Set(
      rows(index).map((entry) => {
        const tab = entry.indexOf(9);
        if (tab < 0) unavailable();
        return key(entry.subarray(tab + 1));
      }),
    );
    let pending: Buffer[] = [empty];
    const untracked: Buffer[] = [];
    const root = openRoot(this.root);
    try {
      while (pending.length) {
        const candidates = new Map<string, { path: Buffer; mode: number }>();
        for (const path of pending) {
          const fd = directory(root, path.length ? splitPath(path) : []);
          if (fd === null) unavailable();
          try {
            for (const name of children(fd)) {
              if (name.equals(bytes(".git"))) {
                if (path.length) unavailable();
                continue;
              }
              const child = path.length ? Buffer.concat([path, bytes("/"), name]) : name;
              const info = statAt(fd, name);
              if (!info) unavailable();
              const mode = kind(info);
              if (!tracked.has(key(child))) {
                const candidate = mode === DIRECTORY ? Buffer.concat([child, bytes("/")]) : child;
                candidates.set(key(candidate), { path: candidate, mode });
              }
            }
          } finally {
            closeSync(fd);
          }
        }
        const ignored = candidates.size
          ? new Set(
              rows(
                this.git(
                  ["check-ignore", "--no-index", "-z", "--stdin"],
                  true,
                  Buffer.concat([
                    join(
                      [...candidates.values()].map((candidate) => candidate.path),
                      nul,
                    ),
                    nul,
                  ]),
                ),
              ).map(key),
            )
          : new Set<string>();
        pending = [];
        for (const [id, { path, mode }] of candidates) {
          if (ignored.has(id)) continue;
          if (mode === DIRECTORY) pending.push(path.subarray(0, -1));
          else if (mode === REGULAR || mode === SYMLINK) untracked.push(path);
          else unavailable();
        }
      }
    } finally {
      closeSync(root);
    }
    return [index, Buffer.concat(untracked.sort(Buffer.compare).flatMap((path) => [path, nul]))];
  }

  private stagedSize(head: Buffer): void {
    const args = [
      "diff",
      "--cached",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "-z",
    ];
    if (!head.subarray(0, 7).equals(bytes("unborn:"))) args.push(head.toString("ascii"));
    const records = rows(this.git([...args, "--"]));
    if (records.length % 2) unavailable();
    const oids: string[] = [];
    for (let i = 0; i < records.length; i += 2) {
      const fields = records[i].toString("ascii").trim().split(/\s+/);
      if (fields.length !== 5 || !["A", "D", "M", "T"].includes(fields[4])) unavailable();
      if (fields[1] !== "000000") {
        if (!["100644", "100755", "120000"].includes(fields[1])) unavailable();
        oids.push(fields[3]);
      }
    }
    if (oids.length) {
      const records = this.git(["cat-file", "--batch-check"], false, bytes(oids.join("\n") + "\n"))
        .toString("ascii")
        .trimEnd()
        .split("\n");
      if (records.length !== oids.length) unavailable();
      for (let i = 0; i < records.length; i++) {
        const fields = records[i].trim().split(/\s+/);
        if (fields.length !== 3 || fields[0] !== oids[i] || fields[1] !== "blob" || !/^\d+$/.test(fields[2]))
          unavailable();
        this.charge(BigInt(fields[2]));
      }
    }
  }

  private file(
    root: number,
    path: Buffer,
    untracked: boolean,
  ): { mode: string; oid: string; content: Buffer; size: bigint; permissions: string } {
    const missing = { mode: "missing", oid: "", content: empty, size: 0n, permissions: "" };
    const parts = splitPath(path);
    if (parts.some((part) => !part.length || [".", "..", ".git"].includes(part.toString("latin1").toLowerCase())))
      unavailable();
    const parent = directory(root, parts.slice(0, -1));
    if (parent === null) return missing;
    try {
      const name = parts.at(-1)!;
      const before = statAt(parent, name);
      if (!before) return missing;
      if (before.size < 0n || (untracked && before.size > LIMIT - this.used)) unavailable();
      const content = createHash("sha256");
      const blob = createHash(this.algorithm).update(bytes(`blob ${before.size}\0`));
      const update = (chunk: Buffer) => {
        content.update(chunk);
        blob.update(chunk);
      };
      let mode: string;
      if (kind(before) === SYMLINK) {
        update(linkAt(parent, name, before.size));
        mode = "120000";
      } else if (kind(before) === REGULAR) {
        readAt(parent, name, before, update);
        mode = before.mode & 0o111n ? "100755" : "100644";
      } else return unavailable();
      const after = statAt(parent, name);
      if (!after || !same(before, after)) unavailable();
      return {
        mode,
        oid: blob.digest("hex"),
        content: content.digest(),
        size: before.size,
        permissions: String(Number(before.mode & 0o7777n)),
      };
    } finally {
      closeSync(parent);
    }
  }

  evidence(): string {
    const head = this.head();
    const [index, untracked] = this.listing();
    const entries = new Map<string, { path: Buffer; mode: string; oid: string }>();
    for (const entry of rows(index)) {
      const tab = entry.indexOf(9);
      if (tab < 0) unavailable();
      const [flag, mode, oid, stage, extra] = entry.subarray(0, tab).toString("ascii").trim().split(/\s+/);
      if (flag !== "H" || stage !== "0" || extra !== undefined || !["100644", "100755", "120000"].includes(mode))
        unavailable();
      const path = entry.subarray(tab + 1);
      entries.set(key(path), { path, mode, oid });
    }
    this.stagedSize(head);
    this.add(bytes("source-first-evidence-v1"), this.root, head, index);
    const paths = new Map([...entries].map(([id, entry]) => [id, entry.path]));
    for (const path of rows(untracked)) paths.set(key(path), path);
    const root = openRoot(this.root);
    try {
      for (const path of [...paths.values()].sort(Buffer.compare)) {
        const tracked = entries.get(key(path));
        const file = this.file(root, path, !tracked);
        if (!tracked || (file.mode !== "missing" && (file.mode !== tracked.mode || file.oid !== tracked.oid)))
          this.charge(file.size);
        if (!tracked && file.mode === "missing") unavailable();
        this.add(
          bytes(tracked ? "tracked" : "untracked"),
          path,
          bytes(file.mode),
          bytes(file.permissions),
          file.content,
        );
      }
    } finally {
      closeSync(root);
    }
    const [finalIndex, finalUntracked] = this.listing();
    if (!head.equals(this.head()) || !index.equals(finalIndex) || !untracked.equals(finalUntracked))
      unavailable();
    return this.digest.digest("hex");
  }
}

export function main(args: string[]): void {
  try {
    if (args.length) unavailable();
    console.log(new Checkout().evidence());
  } catch {
    unavailable();
  }
}
