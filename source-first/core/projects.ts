import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as absolute } from "node:path";
import { canonical, execute, fail, isDir, isFile, lines, output, within, type Env } from "./system.ts";

export function identity(path: string) {
  const label = basename(path)
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  return (label || "project") + "-" + createHash("sha256").update(path).digest("hex").slice(0, 12);
}

function registrations(path: string, env: Env) {
  const fields = output(["git", "-C", path, "worktree", "list", "--porcelain", "-z"], env).split("\0");
  return new Set(
    fields.filter((field) => field.startsWith("worktree ")).map((field) => canonical(field.slice(9))),
  );
}

export function resolve(
  directory: string,
  task: string | undefined,
  store: string,
  env: Env,
): [string, string | undefined] {
  const start = directory.replace(/^~(?=\/|$)/, () => homedir());
  let path = realpathSync.native(absolute(start));
  if (!isDir(path)) fail(`not a directory: ${path}`);
  const git = execute(["git", "-C", path, "rev-parse", "--show-toplevel"], env);
  if (git.status === 0) path = realpathSync.native(git.stdout.replace(/\n$/, ""));

  // Only managed worktrees are grouped with the original project. Independently
  // created worktrees keep their own sessions.
  if (within(store, path)) {
    if (dirname(dirname(path)) !== store || git.status !== 0) fail("not a registered task checkout");
    const owner = basename(dirname(path));
    task ??= basename(path);
    const roots = [...registrations(path, env)].filter((root) => identity(root) === owner);
    if (roots.length !== 1 || !isDir(roots[0])) fail("cannot identify the original checkout");
    path = roots[0];
  }
  if (/[\n\r\t]|;$/.test(path)) fail("unsupported characters in checkout path");
  if (task !== undefined && !/^[a-z][a-z0-9_-]{0,31}$/.test(task))
    fail("use 1–32 lowercase letters, digits, - or _, starting with a letter");
  return [path, task];
}

export function checkout(root: string, task: string, store: string, env: Env, create: boolean): string {
  if (task === "main") return root;
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(task)) fail("invalid task");
  const name = identity(root),
    branch = `sf/${name.slice(-12)}/${task}`;
  const path = join(store, name, task);
  if (canonical(path) !== path || within(root, path)) fail("refusing a redirected or nested task directory");
  if (existsSync(path)) {
    if (
      !isDir(path) ||
      !isFile(join(path, ".git")) ||
      !registrations(root, env).has(path) ||
      !registrations(path, env).has(root)
    )
      fail(`not a registered worktree: ${path}`);
    const head = execute(["git", "-C", path, "symbolic-ref", "--quiet", "HEAD"], env);
    if (head.status !== 0 || head.stdout.trim() !== "refs/heads/" + branch)
      fail(`expected ${branch} at ${path}; inspect before resuming`);
    return path;
  }
  if (!create) fail(`missing worktree for live task ${task}`);
  const base = execute(["git", "-C", root, "rev-parse", "--verify", "HEAD^{commit}"], env);
  if (base.status !== 0) fail("a new task needs a Git checkout with a commit");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Never reset, force, clean up, or trust a branch after a checkout hook.
  const added = execute(["git", "-C", root, "worktree", "add", "-b", branch, path, base.stdout.trim()], env);
  if (added.status !== 0) fail(added.stderr.trim() || "could not create worktree");
  process.stderr.write(added.stderr + added.stdout);
  return checkout(root, task, store, env, false);
}

export function candidates(active: string[], store: string, env: Env, sessions: boolean) {
  const roots = new Map<string, string>(active.map((path) => [path, "open"]));
  if (!sessions && Bun.which("zoxide")) {
    for (const item of lines(execute(["zoxide", "query", "-l"], env).stdout)) {
      if (!item.startsWith("/")) continue;
      let path: string;
      try {
        path = realpathSync.native(item);
      } catch {
        continue;
      }
      if (!isDir(path) || within(store, path)) continue;
      // Deduplicate nested visits without starting Git for each recent entry.
      while (true) {
        if (existsSync(join(path, ".git"))) {
          if (!roots.has(path)) roots.set(path, "git");
          break;
        }
        if (path === dirname(path)) break;
        path = dirname(path);
      }
    }
  }
  if (!roots.size)
    fail(
      sessions
        ? "no open sessions; open a project first"
        : "no open or recent projects; supply a directory instead",
    );
  return roots;
}
