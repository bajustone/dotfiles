import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "..");
const LOCK = join(ROOT, "nvim/editor-lock.json");
const DATA = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
const SKIP = new Set([
  ".github",
  ".vim",
  "Examples",
  "assets",
  "contrib",
  "docker",
  "docs",
  "media",
  "parser",
  "parser-info",
  "scripts",
  "spec",
  "src",
  "test",
  "tests",
]);
const BUILT: Record<string, string[]> = {
  "telescope-fzf-native.nvim": ["build/libfzf.so"],
  LuaSnip: ["deps/luasnip-jsregexp.so", "lua/luasnip-jsregexp.lua"],
  "markdown-preview.nvim": ["app/node_modules"],
};
function fail(message: string): never {
  throw new Error(message);
}
function finish(stage: string, dest: string): void {
  const manifest = join(stage, "rplugin.vim"),
    python = join(DATA, "nvim/python-host/bin/python");
  const quote = (path: string) => "'" + path.replaceAll("'", "''") + "'";
  const lines = ["set nomore", `let g:python3_host_prog = ${quote(python)}`];
  for (const name of readdirSync(stage).sort())
    if (existsSync(join(stage, name, "doc")))
      lines.push(`execute "helptags " . fnameescape(${quote(join(stage, name, "doc"))})`);
  if (existsSync(python) && existsSync(join(stage, "molten-nvim")))
    lines.push(
      `execute "set runtimepath+=" . fnameescape(${quote(join(stage, "molten-nvim"))})`,
      "runtime plugin/rplugin.vim",
      `let g:loaded_remote_plugins = ${quote(manifest)}`,
      "UpdateRemotePlugins",
    );
  const script = join(stage, "finish.vim");
  writeFileSync(script, lines.join("\n") + "\n");
  const result = spawnSync("nvim", ["--clean", "--headless", "-S", script, "+qa!"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  rmSync(script, { force: true });
  if (result.error || result.status !== 0)
    fail("Could not prepare the runtime:\n" + (result.stderr || result.error?.message || "nvim failed"));
  if (existsSync(manifest)) writeFileSync(manifest, readFileSync(manifest, "utf8").replaceAll(stage, dest));
  else console.log(`Skipping notebooks: ${result.stderr.trim() || `no Python host at ${python}`}`);
}
export function install(cache?: string): void {
  const pins = JSON.parse(readFileSync(LOCK, "utf8")) as Record<string, string>;
  const parent = join(DATA, "nvim-source-first"),
    dest = join(parent, "runtime-" + createHash("sha256").update(readFileSync(LOCK)).digest("hex").slice(0, 12));
  if (existsSync(dest)) {
    if (!existsSync(join(dest, "manifest.json")))
      fail(`Incomplete runtime: ${dest}. Inspect it before reinstalling.`);
    console.log(`Already installed: ${dest}`);
    return;
  }
  mkdirSync(parent, { mode: 0o700, recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  env.GIT_NO_LAZY_FETCH = "1";
  const base = cache || join(DATA, "nvim/lazy");
  const temp = mkdtempSync(join(parent, ".stage-")),
    stage = join(temp, "runtime");
  try {
    mkdirSync(stage);
    const run = (args: string[], input?: Uint8Array): Uint8Array => {
      const r = Bun.spawnSync(args, { env, stdin: input });
      if (r.exitCode !== 0) fail(new TextDecoder().decode(r.stderr));
      return r.stdout;
    };
    for (const [name, commit] of Object.entries(pins)) {
      const repo = join(base, name);
      if (!existsSync(join(repo, ".git"))) fail(`Missing local plugin checkout: ${repo}`);
      const top = new TextDecoder()
        .decode(run(["git", "-C", repo, "ls-tree", "--name-only", "-z", commit]))
        .split("\0")
        .filter((p) => p && !SKIP.has(p));
      const archive = run(["git", "-C", repo, "archive", "--format=tar", commit, "--", ...top]);
      const target = join(stage, name);
      mkdirSync(target);
      run(["tar", "-xf", "-", "-C", target], archive);
      for (const path of BUILT[name] || []) {
        const source = join(repo, path),
          out = join(target, path);
        if (existsSync(source)) {
          mkdirSync(join(out, ".."), { recursive: true });
          cpSync(source, out, { recursive: true, dereference: false, verbatimSymlinks: true });
        } else console.log(`Skipping unbuilt ${name}: ${path}`);
      }
    }
    const src = join(base, "nvim-treesitter"),
      destTs = join(stage, "nvim-treesitter");
    mkdirSync(join(destTs, "parser"), { recursive: true });
    const lock = JSON.parse(readFileSync(join(destTs, "lockfile.json"), "utf8")) as Record<
        string,
        { revision?: string }
      >,
      parsers: Record<string, string> = {};
    for (const file of readdirSync(join(src, "parser"))
      .filter((f) => f.endsWith(".so"))
      .sort()) {
      const name = file.slice(0, -3),
        rev = join(src, "parser-info", `${name}.revision`);
      if (!existsSync(rev) || readFileSync(rev, "utf8").trim() !== lock[name]?.revision) {
        console.log(`Skipping unpinned parser: ${name}`);
        continue;
      }
      const artifact = join(destTs, "parser", file);
      copyFileSync(join(src, "parser", file), artifact);
      parsers[name] = createHash("sha256").update(readFileSync(artifact)).digest("hex");
    }
    if (!Object.keys(parsers).length) fail(`No matching compiled parsers under ${src}/parser`);
    finish(stage, dest);
    writeFileSync(
      join(stage, "manifest.json"),
      JSON.stringify({ plugins: pins, parser_sha256: parsers }, null, 2) + "\n",
    );
    renameSync(stage, dest);
    console.log(
      `Installed ${Object.keys(pins).length} pinned packages and ${Object.keys(parsers).length} parsers: ${dest}`,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
