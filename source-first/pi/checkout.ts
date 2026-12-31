/** Which checkout this pane's agent works in, read from Git's own files. Display only; it never writes. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { clean } from "./modal.ts";

/** The same place from its whole name to its shortest one. A folder is named when no branch can be. */
export type Name = { text: string; folder: boolean };
export type Place = { known: boolean; names: Name[] };

const UNKNOWN: Place = { known: false, names: [{ text: "checkout unknown", folder: true }] };
const HEADS = "ref: refs/heads/";
// Git writes this in HEAD when the real one is in a reftable, which only Git itself can read.
const ELSEWHERE = HEADS + ".invalid";
// Branches and folders may contain marks that reorder or hide what is shown.
const plain = (s: string) => clean(s.replace(/[\u200b-\u200f\u2060\ufeff]/g, ""));
const read = (path: string) => readFileSync(path, "utf8").replace(/\r?\n$/, "");
const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
function attempt<T>(get: () => T): T | undefined {
  try { return get(); } catch (error) { if (missing(error)) return; throw error; }
}

/** The checkout around a folder, or nothing outside Git. Throws when Git's files don't make sense. */
export function find(cwd: string) {
  if (!statSync(cwd).isDirectory()) throw new Error("not a folder");
  for (let root = cwd; ; root = dirname(root)) {
    const dot = join(root, ".git");
    const stat = attempt(() => statSync(dot));
    if (stat?.isFile()) {
      const to = /^gitdir: (.+)$/s.exec(read(dot))?.[1];
      if (!to) throw new Error("not a Git link");
      const git = resolve(root, to);
      const common = attempt(() => read(join(git, "commondir")));
      return { root, git, common: common ? resolve(git, common) : git, head: read(join(git, "HEAD")) };
    }
    // Git passes over a folder of this name that is no repository.
    const head = stat?.isDirectory() ? attempt(() => read(join(dot, "HEAD"))) : undefined;
    if (head !== undefined) return { root, git: dot, common: dot, head };
    if (dirname(root) === root) return;
  }
}

/** The other worktrees of the same repository: two of them can end in the same name. */
function others({ root, git, common }: { root: string; git: string; common: string }) {
  const names = attempt(() => readdirSync(join(common, "worktrees"))) ?? [];
  const linked = names.map(name => join(common, "worktrees", name)).filter(dir => dir !== git).flatMap(dir => {
    const dot = attempt(() => read(join(dir, "gitdir")));
    return dot ? [{ root: dirname(resolve(dir, dot)), head: attempt(() => read(join(dir, "HEAD"))) ?? "" }] : [];
  });
  return (git === common ? linked : [...linked, { root: dirname(common), head: attempt(() => read(join(common, "HEAD"))) ?? "" }])
    .filter(other => other.root !== root);
}

const folder = (path: string) => "…/" + plain(basename(path));
const short = (branch: string) => {
  const parts = branch.split("/");
  return parts.length > 2 ? parts[0] + "/…/" + parts.at(-1) : branch;
};

function describe(at: NonNullable<ReturnType<typeof find>>, head: string): Place {
  const rest = others(at);
  // Its fingerprint tells it from another worktree with the same folder name.
  const twin = rest.some(({ root }) => basename(root) === basename(at.root));
  const tree = folder(at.root) + (twin ? " " + createHash("sha256").update(at.root).digest("hex").slice(0, 12) : "");
  const ref = /^ref: (?:refs\/heads\/)?(.+)$/s.exec(head)?.[1];
  if (ref) {
    const branch = plain(ref);
    const brief = short(branch);
    const clear = !rest.some(other => other.head.startsWith(HEADS) && short(plain(other.head.slice(HEADS.length))) === brief);
    return place([{ text: branch, folder: false }, ...(clear ? [{ text: brief, folder: false }] : []), { text: tree, folder: true }]);
  }
  const commit = /^([0-9a-f]{8})[0-9a-f]{32,}$/.exec(head)?.[1];
  if (!commit) throw new Error("not a HEAD");
  return place([tree + "  ·  detached @ " + commit, tree + " @ " + commit, "detached @ " + commit].map(text => ({ text, folder: true })));
}

/** A worktree that is not this pane's own: its branch or folder, and a short form for a narrow row. */
export type Spot = { names: string[]; known: boolean; gone?: boolean };
export function spot(root: string): Spot {
  try {
    if (!statSync(root, { throwIfNoEntry: false })) return { names: [folder(root)], known: true, gone: true };
    const at = find(root);
    if (at?.root !== root) return { names: [folder(root)], known: true, gone: true };
    if (at.head === ELSEWHERE) return { names: [folder(root)], known: true };
    const [first, ...rest] = describe(at, at.head).names;
    if (first.folder) return { names: [(rest[0] ?? first).text], known: true }; // detached: …/folder @ commit
    const last = first.text.split("/").at(-1)!;
    return { names: last === first.text ? [last] : [first.text, "…/" + last], known: true };
  } catch {
    return { names: [], known: false };
  }
}

/** Only while each one is shorter than the last. */
function place(names: Name[]): Place {
  const said: Name[] = [];
  for (const name of names) if (name.text && (!said.length || name.text.length < said.at(-1)!.text.length)) said.push(name);
  return said.length ? { known: true, names: said } : UNKNOWN;
}

function outside(cwd: string) {
  const home = homedir();
  const full = cwd === home ? "~" : cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd;
  return place([plain(full), folder(cwd)].map(text => ({ text, folder: true })));
}

/** Kept up to date without a Git process, except for the rare repository that keeps its HEAD in a reftable. */
export class Checkout {
  private at = 0;
  private said = UNKNOWN;
  private asked?: { stamp: string; head?: string };
  private ticks?: ReturnType<typeof setInterval>;

  constructor(private cwd: string, private changed: () => void) {
    // Nothing is drawn while nothing happens, so a branch changed elsewhere would stay on screen.
    this.ticks = setInterval(() => {
      const before = JSON.stringify(this.said);
      this.refresh();
      if (JSON.stringify(this.said) !== before) this.changed();
    }, 1000);
    this.ticks.unref();
  }

  close() {
    clearInterval(this.ticks);
    this.ticks = undefined;
  }

  /** Where it is now. A frame may ask more than once, and a spinner draws many. */
  get place() {
    if (Math.abs(Date.now() - this.at) > 250) this.refresh();
    return this.said;
  }

  refresh() {
    this.at = Date.now();
    try {
      const found = find(this.cwd);
      const head = found && (found.head === ELSEWHERE ? this.ask(found.root, found.git) : found.head);
      this.said = !found ? outside(this.cwd) : head ? describe(found, head) : UNKNOWN;
    } catch {
      this.said = UNKNOWN; // never the last one that worked
    }
  }

  /** Git's answer for this state of the reftable. Nothing until it is there, and a new state needs a new one. */
  private ask(root: string, git: string) {
    const list = join(git, "reftable/tables.list");
    const { mtimeMs, ino } = statSync(list);
    const stamp = [root, ino, mtimeMs, read(list)].join("\n");
    if (this.asked?.stamp === stamp) return this.asked.head;
    const asked: { stamp: string; head?: string } = this.asked = { stamp };
    const run = (args: string[], done: (out: string) => void) =>
      execFile("git", ["--no-optional-locks", "-C", root, ...args], { encoding: "utf8", timeout: 2000 }, (error, out) => done(error ? "" : out.trim()));
    const answer = (head: string) => {
      if (this.asked !== asked || !this.ticks || !head) return;
      asked.head = head;
      this.refresh();
      this.changed();
    };
    run(["symbolic-ref", "--quiet", "HEAD"], ref => ref ? answer("ref: " + ref) : run(["rev-parse", "--verify", "HEAD"], answer));
    return undefined;
  }
}
