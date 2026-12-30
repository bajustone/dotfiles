import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

export type Env = NodeJS.ProcessEnv;
export const profile = dirname(import.meta.dir);
export const state = join(
  canonical(process.env.XDG_STATE_HOME || join(homedir(), ".local/state")),
  "source-first",
);
export const socket = join(state, "tmux.sock");
export const worktrees = join(state, "worktrees");

export function fail(reason: string): never {
  throw new Error("source-first: " + reason);
}

// Resolve existing ancestors as well as the leaf. A dangling link is not a
// missing directory: never provision a new checkout through one.
export function canonical(path: string): string {
  let dir = resolve(path);
  const missing: string[] = [];
  // Bun on Darwin cannot realpath a Unix socket. Canonicalize its
  // containing directory without opening a socket, FIFO or device.
  while (true) {
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (info && (info.isDirectory() || info.isFile() || info.isSymbolicLink())) break;
    missing.push(basename(dir));
    dir = dirname(dir);
  }
  return join(realpathSync.native(dir), ...missing.reverse());
}

export function within(base: string, path: string) {
  const rel = relative(base, path);
  return rel !== ".." && !rel.startsWith("../");
}

export function isDir(path: string) {
  return !!statSync(path, { throwIfNoEntry: false })?.isDirectory();
}

export function isFile(path: string) {
  return !!statSync(path, { throwIfNoEntry: false })?.isFile();
}

// Typed Pi is a shell fallback. Never trap the interactive shell behind an unresponsive server.
let deadline: number | undefined;
export function boundCommands(ms: number) {
  deadline = Date.now() + ms;
}

export function execute(cmd: string[], env = process.env, timeout?: number) {
  if (deadline) {
    const left = deadline - Date.now();
    if (left <= 0) fail("Pi linking timed out");
    timeout = Math.min(left, timeout ?? left);
  }
  const result = spawnSync(cmd[0], cmd.slice(1), {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.signal) fail(`${basename(cmd[0])} terminated by ${result.signal}`);
  return result;
}

export function output(cmd: string[], env = process.env, timeout?: number) {
  const result = execute(cmd, env, timeout);
  if (result.status !== 0) fail(result.stderr.trim() || `${basename(cmd[0])} exited ${result.status}`);
  return result.stdout.replace(/\n$/, "");
}

export function lines(text: string) {
  return text === "" ? [] : text.split("\n");
}
