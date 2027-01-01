/** A private, pinned pi-vim. Never change the user's Pi installation or settings. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { canonical, fail, isFile, profile, type Env } from "./system.ts";

export const VERSION = "0.16.0";
const INTEGRITY = "s8dH2R4OOmviGi5TvcqMk/N4obBPxbQZhucVmfMShxPu+uHJMu5nIs8f13wH5BIMz6mitmZfwgtPHoxONPJoYQ==";
const data = join(canonical(process.env.XDG_DATA_HOME || join(homedir(), ".local/share")), "source-first");
const pkg = join(data, "pi-vim-" + VERSION);

// Pi's own commands, non-interactive switches and explicit session choices.
export const COMMANDS = ["install", "remove", "uninstall", "update", "list", "config", "auth", "mcp"];
const prints = ["-p", "--print", "--mode", "--export", "--list-models", "-h", "--help", "-v", "--version"];
export const SESSIONS = [
  "-r",
  "--resume",
  "--session",
  "--session-dir",
  "--session-id",
  "--fork",
  "--no-session",
];

// Node loads the adapter. Its versioned snapshot and history helpers must
// keep working after a dotfiles update or rollback.
const adapter = [
  "profile",
  "clipboard",
  "context",
  "agents",
  "activity",
  "places",
  "engine",
  "look",
  "checkout",
  "tabs",
  "tab-host",
  "modal",
  "turns",
  "reader",
  "protocol",
  "log",
  "watch",
  "worked",
  "keep",
  "progress",
  "proposal",
  "interview",
];
const files = [
  ...adapter.map((name) => "pi/" + name + ".ts"),
  "pi/skills/source-first-diagnose/SKILL.md",
  "pi/skills/source-first-plan/SKILL.md",
  "run",
  "bootstrap.ts",
  "bunfig.toml",
  "mise.toml",
  "core/turns.ts",
  "core/turns-private.ts",
  "core/worktrees.ts",
  "core/lock.ts",
  "core/activity.ts",
  "core/history.ts",
  "core/history-store.ts",
  "core/projects.ts",
  "core/system.ts",
];
function destination(file: string) {
  return file.replace(/^pi\//, "");
}
function revision() {
  const hash = createHash("sha256");
  for (const file of files)
    hash
      .update(destination(file))
      .update("\0")
      .update(readFileSync(join(profile, file)))
      .update("\0");
  return join(pkg, "profile-" + hash.digest("hex").slice(0, 12));
}
function complete(dir: string) {
  return (
    isFile(join(pkg, "package/index.ts")) &&
    files.every((file) => isFile(join(dir, destination(file)))) &&
    !!(statSync(join(dir, "run")).mode & 0o100)
  );
}
/** The name of the version that these files make. A running Pi reports its own as @sf-adapter. */
export const version = () => basename(revision());
export function installed() {
  return complete(revision());
}

/** Installed once, but not for these files. Bringing it up to date needs no download. */
export function outdated() {
  return process.env.SOURCE_FIRST_NATIVE_PI !== "1" && existsSync(pkg) && !installed();
}

export function status(env: Env) {
  if (env.SOURCE_FIRST_NATIVE_PI === "1") return "native (SOURCE_FIRST_NATIVE_PI=1)";
  const dir = revision();
  if (complete(dir)) return join(dir, "profile.ts");
  return existsSync(pkg)
    ? "outdated or incomplete; rerun source-first --setup-pi"
    : "native; run source-first --setup-pi for Vim";
}

export function args(env: Env) {
  if (env.SOURCE_FIRST_NATIVE_PI === "1" || !existsSync(pkg)) return [];
  const dir = revision();
  if (!complete(dir)) fail("Pi prompt outdated or incomplete; rerun source-first --setup-pi");
  return ["--extension", join(dir, "profile.ts")];
}

export function typed(args: string[], theme: string) {
  const options = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const command = [...options];
  // Pi removes --agent-dir and its value before checking for commands.
  for (let i; (i = command.indexOf("--agent-dir")) !== -1 && i + 1 < command.length; ) command.splice(i, 2);
  if (
    COMMANDS.includes(command[0]) ||
    process.env.SOURCE_FIRST_NATIVE_PI === "1" ||
    options.some((x) => prints.includes(x) || x === "-ne" || x === "--no-extensions")
  )
    return [];
  const dir = revision();
  if (!complete(dir)) {
    console.error(
      "source-first: Pi's Vim prompt is missing or outdated, so this is plain Pi; run source-first --setup-pi",
    );
    return [];
  }
  const added: string[] = [];
  if (!options.some((x) => ["--theme", "--use-theme", "--no-themes"].includes(x)))
    added.push("--theme", theme, "--use-theme", basename(theme, ".json"));
  if (!options.some((x) => x.startsWith(data + "/pi-vim-"))) added.push("--extension", join(dir, "profile.ts"));
  return added;
}

export function install() {
  mkdirSync(data, { mode: 0o700, recursive: true });
  const stage = mkdtempSync(join(data, ".pi-stage-"));
  try {
    if (!existsSync(pkg)) {
      const pack = spawnSync("npm", ["pack", "--silent", "--ignore-scripts", "pi-vim@" + VERSION], {
        cwd: stage,
        encoding: "utf8",
      });
      if (pack.status !== 0) fail(pack.stderr?.trim() || pack.error?.message || "npm pack failed");
      const archive = join(stage, "pi-vim-" + VERSION + ".tgz");
      const digest = createHash("sha512").update(readFileSync(archive)).digest("base64");
      if (digest !== INTEGRITY) fail("unexpected pi-vim archive; refusing to extract");
      const unpack = join(stage, "runtime");
      mkdirSync(unpack);
      if (
        spawnSync("tar", ["-xzf", archive, "-C", unpack]).status !== 0 ||
        !isFile(join(unpack, "package/index.ts"))
      )
        fail("could not extract pi-vim archive");
      renameSync(unpack, pkg);
    }
    if (!isFile(join(pkg, "package/index.ts"))) fail("incomplete package; inspect " + pkg);
    const dir = revision();
    if (!existsSync(dir)) {
      const pending = join(stage, "adapter");
      for (const file of files) {
        const to = join(pending, destination(file));
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, readFileSync(join(profile, file)));
      }
      chmodSync(join(pending, "run"), 0o755);
      if (revision() !== dir) fail("adapter changed during setup; retry");
      renameSync(pending, dir);
    }
    if (!complete(dir)) fail("incomplete adapter; inspect " + dir);
    console.log("Source First Pi editor:", join(dir, "profile.ts"));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
