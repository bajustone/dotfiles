import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export const VERSION = "0.16.0";
const INTEGRITY = "s8dH2R4OOmviGi5TvcqMk/N4obBPxbQZhucVmfMShxPu+uHJMu5nIs8f13wH5BIMz6mitmZfwgtPHoxONPJoYQ==";
const DATA = resolve(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "source-first");
const PACKAGE = join(DATA, `pi-vim-${VERSION}`), SOURCE = resolve(import.meta.dir, "../pi");
export const COMMANDS = ["install", "remove", "uninstall", "update", "list", "config", "auth", "mcp"] as const;
const PRINTS = ["-p", "--print", "--mode", "--export", "--list-models", "-h", "--help", "-v", "--version"];
export const SESSIONS = ["-r", "--resume", "--session", "--session-dir", "--session-id", "--fork", "--no-session"] as const;
const FILES = ["profile.ts", "context.ts", "agents.ts", "places.ts", "engine.ts", "look.ts", "modal.ts", "turns.ts", "reader.ts", "protocol.ts", "turns-private.ts", "bootstrap.ts", "bunfig.toml", "mise.toml", "run", "core/turns.ts", "core/lock.ts"];
function source(name: string): string { return join(name.startsWith("core/") || ["bootstrap.ts", "bunfig.toml", "mise.toml", "run"].includes(name) ? resolve(SOURCE, "..") : SOURCE, name); }
function revision(): string { return createHash("sha256").update(FILES.map(f => readFileSync(source(f))).reduce((a, b, i) => i ? Buffer.concat([a, Buffer.from([0]), b]) : b)).digest("hex").slice(0, 12); }
function extension(): string { return join(PACKAGE, `profile-${revision()}`, "profile.ts"); }
export function installed(): boolean { const dir = join(PACKAGE, `profile-${revision()}`); return FILES.every(f => existsSync(join(dir, f))) && existsSync(join(PACKAGE, "package/index.ts")); }
export function status(env: NodeJS.ProcessEnv): string { if (env.SOURCE_FIRST_NATIVE_PI === "1") return "native (SOURCE_FIRST_NATIVE_PI=1)"; if (installed()) return extension(); if (existsSync(PACKAGE)) return "outdated or incomplete; rerun source-first --setup-pi"; return "native; run source-first --setup-pi for Vim"; }
export function args(env: NodeJS.ProcessEnv): string[] { if (env.SOURCE_FIRST_NATIVE_PI === "1" || !existsSync(PACKAGE)) return []; if (!installed()) throw new Error(`source-first: Pi prompt ${status(env)}`); return ["--extension", extension()]; }
export function typed(args: string[], theme: string): string[] {
  const options = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const command = [...options]; while (command.slice(0, -1).includes("--agent-dir")) { const at = command.indexOf("--agent-dir"); command.splice(at, 2); }
  if ((command.length > 0 && (COMMANDS as readonly string[]).includes(command[0])) || process.env.SOURCE_FIRST_NATIVE_PI === "1" || options.some(x => [...PRINTS, "-ne", "--no-extensions"].includes(x))) return [];
  if (!installed()) { console.error("source-first: Pi's Vim prompt is missing or outdated, so this is plain Pi; run source-first --setup-pi"); return []; }
  const added: string[] = [];
  if (!options.some(x => ["--theme", "--use-theme", "--no-themes"].includes(x))) added.push("--theme", theme, "--use-theme", theme.replace(/\.[^.]+$/, "").split("/").at(-1)!);
  if (!options.some(x => x.startsWith(`${DATA}/pi-vim-`))) added.push("--extension", extension());
  return added;
}
export function install(): void {
  mkdirSync(DATA, { mode: 0o700, recursive: true });
  const tmpResult = Bun.spawnSync(["mktemp", "-d", join(DATA, ".pi-stage.XXXXXX")]); if (tmpResult.exitCode) throw new Error("source-first: could not create Pi staging directory");
  const stage = new TextDecoder().decode(tmpResult.stdout).trim();
  try {
    if (!existsSync(PACKAGE)) {
      const pack = spawnSync("npm", ["pack", "--silent", "--ignore-scripts", `pi-vim@${VERSION}`], { cwd: stage, encoding: "utf8" });
      if (pack.error || pack.status !== 0) throw new Error(pack.stderr || pack.error?.message || "source-first: npm pack failed");
      const archive = join(stage, `pi-vim-${VERSION}.tgz`), digest = createHash("sha512").update(readFileSync(archive)).digest();
      if (!digest.equals(Buffer.from(INTEGRITY, "base64"))) throw new Error("source-first: unexpected pi-vim archive; refusing to extract");
      const unpack = join(stage, "runtime"); mkdirSync(unpack); const tar = spawnSync("tar", ["-xzf", archive, "-C", unpack]); if (tar.status !== 0) throw new Error("source-first: could not extract pi-vim archive"); renameSync(join(unpack, "package"), PACKAGE);
    }
    if (!existsSync(join(PACKAGE, "package/index.ts"))) throw new Error(`source-first: incomplete package; inspect ${PACKAGE}`);
    const target = join(PACKAGE, `profile-${revision()}`);
    if (!existsSync(target)) { mkdirSync(target); for (const name of FILES) { const from = source(name), to = join(target, name); mkdirSync(resolve(to, ".."), { recursive: true }); writeFileSync(to, readFileSync(from)); chmodSync(to, statSync(from).mode & 0o7777); } }
    if (!installed()) throw new Error(`source-first: incomplete adapter; inspect ${target}`);
  } finally { Bun.spawnSync(["rm", "-rf", stage]); }
  console.log("Source First Pi editor:", extension());
}
