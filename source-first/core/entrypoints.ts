import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  chmodSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { canonical, isDir } from "./system.ts";
import { dirname, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";

const HERE = resolve(import.meta.dir, "..");
const HOME = homedir();
const CONFIG = process.env.XDG_CONFIG_HOME || join(HOME, ".config");
const NOTE = "# Source First is the default. Undo with: source-first --default off";
const LINE = `config-file = ?"${join(HERE, "default/ghostty.conf")}"`;
const LINKS: [string, string][] = [
  [join(CONFIG, "nvim-source-first"), join(HERE, "nvim")],
  [join(HOME, ".zsh/90-source-first.zsh"), join(HERE, "default/shell.zsh")],
];

function ghostty(): string {
  const mac = join(HOME, "Library/Application Support/com.mitchellh.ghostty");
  const places = [
    join(mac, "config.ghostty"),
    join(mac, "config"),
    join(CONFIG, "ghostty/config.ghostty"),
    join(CONFIG, "ghostty/config"),
  ];
  return (
    places.find((p) => existsSync(p) && statSync(p).isFile()) ||
    join(process.platform === "darwin" ? mac : join(CONFIG, "ghostty"), "config")
  );
}
function linked(link: string, target: string): boolean {
  try {
    return lstatSync(link).isSymbolicLink() && realpathSync(link) === realpathSync(target);
  } catch {
    return false;
  }
}
function state(): [string, boolean, string][] {
  const path = ghostty();
  const lines = existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8").split(/\r?\n/) : [];
  return [
    ["Ghostty windows", lines.includes(LINE), path],
    ...LINKS.map(
      ([link, target], i) =>
        [["nvim", "shell (jt, pi)"][i], linked(link, target), link] as [string, boolean, string],
    ),
  ];
}
export function show(): void {
  for (const [label, on, path] of state())
    console.log(`${label.padEnd(16)} ${(on ? "Source First" : "normal").padEnd(13)} ${path}`);
}
function write(path: string, text: string): void {
  // Edit through a dotfiles link without replacing the link itself. Stage on
  // the same filesystem, away from any pre-existing file next to the config.
  path = canonical(path);
  mkdirSync(dirname(path), { recursive: true });
  const dir = mkdtempSync(join(dirname(path), ".source-first-"));
  try {
    const staged = join(dir, "config");
    writeFileSync(staged, text, { mode: 0o600 });
    if (existsSync(path)) chmodSync(staged, statSync(path).mode & 0o777);
    renameSync(staged, path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function valid(path: string): boolean {
  const binary = Bun.which("ghostty");
  if (!binary) return true;
  return spawnSync(binary, ["+validate-config", `--config-file=${path}`]).status === 0;
}
export function on(): void {
  for (const [link, target] of LINKS) {
    if (lstatSync(link, { throwIfNoEntry: false }) && !linked(link, target))
      throw new Error(`source-first: ${link} already exists and is not ours; nothing was changed`);
    if (!isDir(dirname(link))) throw new Error(`source-first: missing ${dirname(link)}; nothing was changed`);
  }
  const path = ghostty(),
    before = existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : "";
  if (!before.split(/\r?\n/).includes(LINE)) {
    write(path, before + (!before || before.endsWith("\n") ? "" : "\n") + `\n${NOTE}\n${LINE}\n`);
    if (!valid(path)) {
      write(path, before);
      throw new Error(
        "source-first: Ghostty rejected the change, so its config was restored; nothing else was changed",
      );
    }
  }
  for (const [link, target] of LINKS)
    if (!linked(link, target)) symlinkSync(relative(realpathSync(dirname(link)), target), link);
  show();
  console.log(
    "\nNew Ghostty windows use it after Cmd-Shift-, (reload) or a restart. Open a new shell for nvim, pi and jt.",
  );
}
export function off(): void {
  const path = ghostty();
  if (existsSync(path) && statSync(path).isFile()) {
    const before = readFileSync(path, "utf8");
    const after = before
      .replace(`\n${NOTE}\n${LINE}\n`, "")
      .split("\n")
      .filter((line) => line !== NOTE && line !== LINE)
      .join("\n");
    if (after !== before) write(path, after);
  }
  for (const [link, target] of LINKS) if (linked(link, target)) unlinkSync(link);
  show();
  console.log("\nYour tasks, worktrees and conversations are untouched. Reload Ghostty and open a new shell.");
}
