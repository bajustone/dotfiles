/** Every worktree of this repository, and what is known about each. Read only: no fetch, index, ref or lock is touched. */
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { identity } from "./projects.ts";
import { canonical, socket, state, worktrees as store } from "./system.ts";

export interface Listed {
  path: string;
  head: string;
  branch?: string; // whole ref; absent when detached
  bare?: boolean;
  locked?: string;
  missing?: boolean;
}
export interface Worktree extends Omit<Listed, "bare"> {
  here: boolean;
  original: boolean;
  task?: string; // made with Ctrl-S t
  window?: string; // where it is open
  files?: number; // uncommitted and untracked; absent when unknown
  /** The nearest other worktree branch that this one contains. */
  parent?: string;
  commits?: number; // since the parent, or else the base
  total?: number; // since the base
  start?: string; // the commit to compare with for this stage
  root?: string; // the commit to compare with for all of it
  unpushed?: number; // commits on no remote
  loose?: boolean; // its commits are on no branch at all
  subject?: string;
  at?: number;
  changed?: boolean; // since your message; absent without one
}
export interface Report {
  base?: string; // as people name it: main
  remote?: string;
  fetched?: number;
  asked?: number; // your message
  worktrees: Worktree[];
}

const LIMIT = 2000, // commits read per worktree
  WAIT = 8000;
const pair = () => (/^[0-9a-f]{32}$/.test(process.env.SOURCE_FIRST_PAIR ?? "") ? process.env.SOURCE_FIRST_PAIR! : undefined);
const seconds = (path: string) => {
  try {
    return statSync(path).mtimeMs / 1000;
  } catch {
    return 0;
  }
};

export function parse(raw: string): Listed[] {
  return raw.split("\0\0").flatMap((entry) => {
    const found: Partial<Listed> = {};
    for (const field of entry.split("\0")) {
      const at = field.indexOf(" "),
        key = at < 0 ? field : field.slice(0, at),
        value = at < 0 ? "" : field.slice(at + 1);
      if (key === "worktree") found.path = value;
      else if (key === "HEAD") found.head = value;
      else if (key === "branch") found.branch = value;
      else if (key === "bare") found.bare = true;
      else if (key === "locked") found.locked = value || "no reason given";
    }
    return found.path ? [{ head: "", ...found } as Listed] : [];
  });
}

const env = () => {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined && (!key.startsWith("GIT_") || key.startsWith("GIT_CONFIG_"))) clean[key] = value;
  return { ...clean, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
};
/** Undefined when Git cannot say: never an empty answer. */
export async function git(cwd: string, args: string[], cmd = ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]) {
  try {
    const child = Bun.spawn([...cmd, ...args], { cwd, env: env(), stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: WAIT, killSignal: "SIGKILL" });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 && !child.signalCode ? out : undefined;
  } catch {
    return undefined; // the folder is gone, or Git is
  }
}

// ── The base of this project ──────────────────────────────────────────────────

const chosen = (common: string) => join(state, "bases", createHash("sha256").update(common).digest("hex").slice(0, 32));
/** Kept with Source First's own state: it is a preference, not part of the repository. */
export function setBase(common: string, name?: string) {
  const path = chosen(common);
  if (!name) {
    try {
      unlinkSync(path);
    } catch {
      /* nothing was chosen */
    }
    return;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, name, { mode: 0o600 });
}
async function findBase(cwd: string, common: string, remote?: string) {
  let wanted: string | undefined;
  try {
    wanted = readFileSync(chosen(common), "utf8");
  } catch {
    /* none chosen */
  }
  const names = wanted ? [...(remote ? [`refs/remotes/${remote}/${wanted}`] : []), `refs/heads/${wanted}`] : [];
  if (!wanted && remote) names.push((await git(cwd, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]))?.trim() ?? "");
  if (!wanted) names.push("refs/heads/main", "refs/heads/master");
  for (const ref of names.filter(Boolean)) {
    const commit = (await git(cwd, ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]))?.trim();
    if (commit) return { commit, name: ref.replace(/^refs\/(?:heads\/|remotes\/[^/]+\/)/, "") };
  }
}

// ── Your last message ─────────────────────────────────────────────────────────

export interface Asked {
  at: number;
  heads: Record<string, string>;
}
const turn = (id: string) => join(state, "turns", id);
export const askedFile = (home: string) => join(home, "worktrees");
/** Called just before a run that a message of yours starts. */
export function remember(home: string, at: number, listed: Listed[]) {
  const path = askedFile(home),
    next = path + "." + randomBytes(4).toString("hex");
  writeFileSync(next, JSON.stringify({ at, heads: Object.fromEntries(listed.map((w) => [w.path, w.head])) } satisfies Asked), { mode: 0o600 });
  renameSync(next, path);
}
function asked(): Asked | undefined {
  const id = pair();
  try {
    const value = id && JSON.parse(readFileSync(askedFile(turn(id)), "utf8"));
    if (value && typeof value.at === "number" && value.heads && typeof value.heads === "object") return value;
  } catch {
    /* no message yet, or a Pi from before this */
  }
}

/** Which windows of the private server are open on which checkout. */
async function windows(): Promise<Map<string, string>> {
  const fields = ["session_name", "window_index", "@sf-root", "@sf-task"].map((f) => `#{${f}}`).join("\t");
  const mine = process.env.TMUX_PANE;
  const [all, own] = await Promise.all([
    git("/", ["-N", "-S", socket, "list-windows", "-a", "-F", fields], ["tmux"]),
    mine ? git("/", ["-N", "-S", socket, "display-message", "-pt", mine, "#{session_name}"], ["tmux"]) : undefined,
  ]);
  const open = new Map<string, string>();
  for (const row of all?.split("\n") ?? []) {
    const [session, index, root, task] = row.split("\t");
    if (!root?.startsWith("/") || !/^\d+$/.test(index)) continue;
    const path = !task || task === "main" ? root : join(store, identity(root), task);
    open.set(path, session === own?.trim() ? "window " + index : "own window");
  }
  return open;
}

const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

export async function list(cwd = process.cwd()): Promise<Report> {
  const [raw, places, remotes] = await Promise.all([
    git(cwd, ["worktree", "list", "--porcelain", "-z"]),
    git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]),
    git(cwd, ["remote"]),
  ]);
  if (raw === undefined || !places) throw new Error("source-first: Git could not list the worktrees");
  const [top, common] = places.split("\n"),
    listed = parse(raw);
  const names = remotes?.split("\n").filter(Boolean) ?? [];
  const remote = names.includes("origin") ? "origin" : names[0];
  const original = listed[0]?.path,
    here = real(top),
    message = asked(),
    key = identity(real(original));
  const [base, open] = await Promise.all([findBase(cwd, canonical(common), remote), windows()]);

  // The commits of each worktree since the base. Sets, so that one read answers what is built on what.
  const since = new Map<string, Set<string>>();
  const read = async (w: Listed): Promise<Worktree> => {
    const { bare: _, ...rest } = w;
    const path = real(w.path);
    const out: Worktree = { ...rest, here: path === here, original: w.path === original, window: open.get(path) };
    const managed = join(store, key) + "/";
    if (path.startsWith(managed) && w.branch === `refs/heads/sf/${key.slice(-12)}/${path.slice(managed.length)}`) out.task = path.slice(managed.length);
    try {
      if (!statSync(w.path).isDirectory()) throw new Error();
      lstatSync(join(w.path, ".git"));
    } catch {
      out.missing = true;
    }
    if (!w.head || /^0+$/.test(w.head)) return out; // no commit yet
    // Objects are shared, so these also work when its folder is gone.
    const [status, commits, unpushed, last, merged, holders] = await Promise.all([
      out.missing ? undefined : git(w.path, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
      base && git(cwd, ["rev-list", "-n", String(LIMIT), w.head, "^" + base.commit]),
      remote ? git(cwd, ["rev-list", "--count", w.head, "--not", "--remotes"]) : undefined,
      git(cwd, ["log", "-1", "--format=%ct%x00%s", w.head]),
      base && git(cwd, ["merge-base", base.commit, w.head]),
      w.branch ? undefined : git(cwd, ["for-each-ref", "--count=1", "--contains", w.head, "refs/heads", "refs/remotes", "refs/tags"]),
    ]);
    if (commits !== undefined) {
      const set = new Set(commits.split("\n").filter(Boolean));
      since.set(w.path, set);
      out.total = out.commits = set.size;
      if (merged) out.root = out.start = merged.trim();
    }
    if (unpushed !== undefined) out.unpushed = Number(unpushed);
    if (last) {
      const [at, subject] = last.replace(/\n$/, "").split("\0");
      out.at = Number(at);
      out.subject = subject;
    }
    if (!w.branch && holders !== undefined) out.loose = holders.trim() === "";
    const paths: string[] = [];
    if (status !== undefined) {
      const fields = status.split("\0");
      for (let i = 0; i < fields.length - 1; i++) {
        paths.push(fields[i].slice(3));
        if (/[RC]/.test(fields[i].slice(0, 2))) i++; // the old name follows
      }
      out.files = paths.length;
    }
    if (message) {
      const before = message.heads[w.path];
      out.changed = before !== w.head || paths.some((p) => seconds(join(w.path, p)) > message.at);
    }
    return out;
  };
  const found = await Promise.all(listed.filter((w) => !w.bare).map(read));

  // Built on: the nearest other branch among them that this one contains whole, if the base does not have it too.
  for (const w of found) {
    const mine = since.get(w.path);
    if (!mine?.size) continue;
    let near = 0;
    for (const other of found) {
      const size = since.get(other.path)?.size ?? 0;
      if (other.head === w.head || !other.branch || !size || size <= near || !mine.has(other.head)) continue;
      near = size;
      w.parent = other.branch;
      w.start = other.head;
      w.commits = mine.size - size;
    }
  }
  // Each worktree has its own record of a fetch made in it.
  const fetched = Math.max(seconds(join(common, "FETCH_HEAD")), ...folders(join(common, "worktrees")).map((dir) => seconds(join(dir, "FETCH_HEAD"))));
  return { base: base?.name, remote, fetched: fetched || undefined, asked: message?.at, worktrees: found };
}
function folders(path: string): string[] {
  try {
    return readdirSync(path).map((name) => join(path, name));
  } catch {
    return [];
  }
}

export async function main([command, ...args]: string[]) {
  if (command === "list" && !args.length) return console.log(JSON.stringify(await list()));
  if (command === "base" && args.length <= 1) {
    const [name] = args,
      common = (await git(process.cwd(), ["rev-parse", "--path-format=absolute", "--git-common-dir"]))?.trim();
    if (!common) throw new Error("source-first: no Git checkout here");
    if (name !== undefined) {
      const known = !name.startsWith("-") && (await git(process.cwd(), ["for-each-ref", "--format=%(refname)", "refs/heads/" + name, "refs/remotes"]))
        ?.split("\n").some((ref) => ref === "refs/heads/" + name || ref.replace(/^refs\/remotes\/[^/]+\//, "") === name);
      if (!known) throw new Error("source-first: no branch of that name");
    }
    setBase(canonical(common), name);
    return console.log(name ?? "");
  }
  throw new Error("source-first: invalid worktrees operation");
}
