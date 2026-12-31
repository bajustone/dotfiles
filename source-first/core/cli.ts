/** Public Source First CLI. Provisioning and inspection deliberately use separate paths. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import * as closing from "./closing.ts";
import * as fleet from "./fleet.ts";
import type { Code } from "./log-codes.ts";
import * as picker from "./picker.ts";
import * as pi from "./pi-profile.ts";
import * as projects from "./projects.ts";
import { remember } from "./restore.ts";
import {
  canonical,
  fail,
  isDir,
  isFile,
  lines,
  output,
  profile,
  socket,
  state,
  worktrees,
  type Env,
} from "./system.ts";
import { withLock } from "./lock.ts";
import { Log, prune } from "../pi/log.ts";
import {
  app,
  checkOrigin,
  clients,
  currentOrigin,
  currentSocket,
  launchLock,
  prepare,
  reopen,
  server,
  socketPresent,
  typedPi,
  workspaceEnvironment,
  type Session,
  type Tools,
} from "./workspace.ts";

const help = `Usage: source-first [options] [directory]
Open an independent Neovim and Pi workspace for a checkout.

  --detach           Prepare without taking focus
  --ghostty          Open a separate Ghostty instance
  --task NAME        Open/create a named worktree; main uses the original checkout
  --new-task         Prompt for a task name
  --home             Resume the last workspace, or pick when one is already attached
  --pick             Search open projects and recent Git roots
  --pick-session     Switch to an existing project session
  --fleet            List existing tasks and Pi state without changing anything
  --pick-agent       Switch to an existing task
  --timeline         Browse activity history, not live status
  --history          List recent activity; --history --help for filters and privacy
  --reload           Load the current version of tmux, Neovim and Pi in this window
  --keys             Show the keyboard guide
  --doctor           Check the toolchain without starting a workspace
  --diagnose         Report recent problems and what runs now; --diagnose --help
  --logs             List diagnostic log entries; --logs --help for filters and privacy
  --explain CODE     Say what a code in the log means and what to try
  --default MODE     Set on, off or status for Ghostty, nvim, pi and jt
  --setup-editor     Install pinned plugins from the local cache [--cache PATH]
  --setup-pi         Install the pinned Pi prompt
  -h, --help         Show this help`;

function usage(reason: string): never {
  console.error("source-first: " + reason + "\nTry source-first --help");
  process.exit(2);
}

const flag = { type: "boolean" } as const,
  value = { type: "string" } as const;
const modes = {
  "setup-pi": flag,
  "setup-editor": flag,
  doctor: flag,
  default: value,
  detach: flag,
  ghostty: flag,
};
const actions = {
  task: value,
  "new-task": flag,
  home: flag,
  pick: flag,
  "pick-session": flag,
  keys: flag,
  fleet: flag,
  "pick-agent": flag,
  open: value,
};
const options = {
  ...modes,
  ...actions,
  side: value,
  origin: value,
  cache: value,
  help: { ...flag, short: "h" },
} as const;

function parse(args: string[]) {
  const { values: opts, positionals } = parseArgs({ args, options, allowPositionals: true });
  for (const group of [modes, actions]) {
    const chosen = Object.keys(group).filter((key) => Object.hasOwn(opts, key));
    if (chosen.length > 1) usage(`--${chosen[1]} not allowed with --${chosen[0]}`);
  }
  if (positionals.length > 1) usage("expected at most one directory");
  if (opts.default !== undefined && !["on", "off", "status"].includes(opts.default))
    usage("--default requires on, off or status");
  if (opts.open !== undefined && (!["pi", "nvim"].includes(opts.open) || !opts.origin))
    usage("--open is used by the Ctrl-S menus");
  if (opts.side !== undefined && !["right", "below"].includes(opts.side)) usage("unknown pane direction");
  if (opts.cache !== undefined && !opts["setup-editor"]) usage("--cache requires --setup-editor");
  if (opts.fleet && (opts.detach || opts.ghostty || opts.origin)) usage("--fleet only lists tasks");
  return { ...opts, directory: positionals[0] ?? process.cwd() };
}

function checkTools(doctor: boolean) {
  const tools: Tools = {};
  if (doctor) console.log(`bun: ${Bun.version} (${process.execPath})`);
  for (const name of ["tmux", "nvim", "pi", "git"]) {
    const binary = Bun.which(name) ?? fail(`missing ${name} on PATH`);
    tools[name] = binary;
    if (doctor || name === "tmux") {
      const env = { ...process.env };
      delete env.PI_PACKAGE_DIR;
      const version = output([binary, name === "tmux" ? "-V" : "--version"], env).split("\n")[0];
      if (doctor) console.log(`${name}: ${version} (${binary})`);
      if (name === "tmux") {
        const match = /^tmux (\d+)\.(\d+)/.exec(version);
        if (!match || Number(match[1]) < 3 || (Number(match[1]) === 3 && Number(match[2]) < 5))
          fail(`tmux 3.5 or newer required; found ${version}`);
      }
    }
  }
  const files = [
    "tmux.conf",
    "ghostty.conf",
    "source-first-mocha.json",
    "nvim/editor-lock.json",
    ..."init ui source lsp context review changes checks keys plugins explorer follow keep places symbol drawer references results agents preview"
      .split(" ")
      .map((name) => "nvim/" + name + ".lua"),
    "core/context.ts",
    "core/evidence.ts",
    "core/turns.ts",
    "default/start",
    "default/shell.zsh",
    "default/ghostty.conf",
  ];
  for (const file of files)
    if (!isFile(join(profile, file)))
      fail(`missing ${join(profile, file)}; keep the launcher in the dotfiles tree`);
  if (doctor) {
    output(["infocmp", "tmux-256color"]);
    if (Bun.which("ghostty")) {
      console.log(output(["ghostty", "+version"]).split("\n")[0]);
      output(["ghostty", "+validate-config", "--config-file=" + join(profile, "ghostty.conf")]);
    } else console.log("Ghostty CLI not on PATH; skipping GUI profile validation");
    const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
    const lock = readFileSync(join(profile, "nvim/editor-lock.json"));
    const runtime = join(data, app, "runtime-" + createHash("sha256").update(lock).digest("hex").slice(0, 12));
    console.log(
      "source runtime:",
      isFile(join(runtime, "manifest.json")) ? runtime : "absent; run source-first --setup-editor",
    );
    console.log("Pi prompt:", pi.status(process.env));
    console.log("source search:", Bun.which("rg") || "missing ripgrep");
    for (const tool of ["fzf", "zoxide"])
      console.log(tool + ":", Bun.which(tool) || "not installed (optional project discovery)");
    console.log(`profile: ${profile}\neditor: ${app}\nsocket: ${socket}\nPi sessions: ${join(state, "pi")}`);
  }
  return tools;
}

function recentDetached(tmux: string[], env: Env) {
  const sessions = server(tmux, env);
  if (!sessions.size) return;
  const fmt = "#{session_name}\t#{session_id}\t#{session_attached}\t0#{session_last_attached}";
  const rows = lines(output([...tmux, "list-sessions", "-F", fmt], env))
    .map((row) => row.split("\t"))
    // Only validated project sessions can take part in the attach decision.
    .filter(([name, sid]) => sid && sessions.get(name)?.sid === sid);
  if (!rows.length || rows.some(([, , count]) => count !== "0")) return;
  return sessions.get(rows.sort((a, b) => Number(b[3]) - Number(a[3]))[0][0]);
}

function pickProject(tmux: string[], tools: Tools, env: Env, sessions: boolean, origin?: string) {
  let at = 0;
  while (true) {
    const available = server(tmux, env);
    const active = [...available.values()].map((s) => s.root).filter(isDir);
    const agents = socketPresent() ? fleet.agents(tmux, worktrees, env) : [];
    const roots = projects.candidates(active, worktrees, env, sessions);
    const [directory, close] = picker.choose(roots, agents, env, sessions, at);
    if (
      !roots.has(directory) ||
      !isDir(directory) ||
      (roots.get(directory) === "git" && !existsSync(join(directory, ".git")))
    )
      fail("stale project selection");
    const name = projects.identity(directory);
    const session = available.get(name);
    if (sessions && session?.root !== directory) fail("session changed; reopen the picker");
    if (!close) return { directory, origin, session: sessions ? session : undefined };
    if (!sessions || !session) fail("session changed; reopen the picker");

    // Ctrl-X closes just the selected session and returns to the same list.
    at = active.indexOf(directory);
    const here = origin?.split("|")[1] === session.sid,
      last = available.size === 1;
    checkOrigin(tmux, origin);
    if (closing.close(tmux, tools, session.sid, directory, worktrees, env, name, here, last)) {
      if (last) return;
      if (here && origin) {
        const client = origin.split("|")[0];
        origin = clients(tmux).find((row) => row.split("|")[0] === client) ?? origin;
      }
    }
  }
}

function askTask(directory: string, env: Env) {
  const label = picker.safe(basename(directory)) + " · " + picker.pathLabel(directory);
  const note = "A new name starts from the last commit, without uncommitted changes.";
  if (Bun.which("fzf"))
    return picker
      .ask(
        "open task",
        label + "\0" + note + "\0Use main for the original checkout.",
        "Ctrl-S t · opens or creates",
        "Task name…",
        env,
      )
      .trim();
  console.log(label + "\n" + note);
  return prompt("Task (main for original, blank to cancel) >")?.trim();
}

// Only which action failed is logged, not its message: that can name files.
let failure: Code = "launcher.failed";
export async function main(args: string[]) {
  try {
    return await dispatch(args);
  } catch (error) {
    const action = args.find((arg) => /^--[a-z-]+$/.test(arg))?.slice(2).replaceAll("-", "_");
    new Log("launcher").write(failure, { kind: action ?? "open" });
    throw error;
  }
}

async function dispatch(args: string[]) {
  // Never parse Pi's own arguments as launcher switches.
  if (args[0] === "--typed-pi") return typedPi(args[1], args.slice(2));
  if (args.length === 1 && args[0] === "--check-pi") {
    if (!pi.installed()) fail("Pi prompt missing or outdated");
    return console.log("pi-vim@" + pi.VERSION);
  }
  // tmux runs this shortly after windows, panes or Pi tabs change, and after a restart of the computer it is all there is.
  if (args.length === 1 && args[0] === "--remember") {
    const git = Bun.which("git"), binary = Bun.which("tmux");
    if (!git || !binary || !socketPresent()) return;
    const env = workspaceEnvironment(git), tmux = [binary, "-u", "-S", socket];
    return withLock(launchLock, () => remember(tmux, env, server(tmux, env).keys()));
  }
  if (args[0] === "--history" || args[0] === "--timeline")
    return (await import("./history-cli.ts")).main(args);
  if (args[0] === "--logs" || args[0] === "--diagnose" || args[0] === "--explain")
    return (await import("./diagnose.ts")).main(args);
  if (args[0] === "--reload") {
    const tools = checkTools(false), env = workspaceEnvironment(tools.git);
    const tmux = [tools.tmux, "-u", "-S", socket];
    if (/^@\d+$/.test(args[1] ?? "") && args.length === 2) return (await import("./reload.ts")).reload(tmux, tools, args[1], env);
    if (args.length > 1) usage("--reload takes no arguments");
    const pane = process.env.TMUX_PANE;
    if (!pane || !currentSocket() || canonical(currentSocket()) !== socket) fail("reload from inside a Source First window");
    // tmux runs it, because the program that asked may be the one that restarts.
    const window = output([...tmux, "display-message", "-p", "-t", pane, "#{window_id}"], env);
    return void output([...tmux, "run-shell", "-b", `source-first --reload '${window}' >/dev/null 2>&1 || :`], env);
  }
  const opts = parse(args);
  if (opts.help) return console.log(help);
  if (opts["setup-pi"]) return pi.install();
  if (opts.default) {
    const entry = await import("./entrypoints.ts");
    return opts.default === "on" ? entry.on() : opts.default === "off" ? entry.off() : entry.show();
  }
  if (opts["setup-editor"]) return (await import("./setup-editor.ts")).install(opts.cache);
  if (opts.keys) return (await import("./key-guide.ts")).show();

  failure = "launcher.check_failed";
  const tools = checkTools(!!opts.doctor);
  failure = "launcher.failed";
  if (opts.doctor) return;
  prune();
  const env = workspaceEnvironment(tools.git);
  const tmux = [tools.tmux, "-u", "-S", socket, "-f", join(profile, "tmux.conf")];
  const current = currentSocket(),
    inside = !!current && canonical(current) === socket;
  if (opts.fleet) return fleet.show(socketPresent() ? fleet.agents(tmux, worktrees, env, true) : []);
  if (opts.open) return reopen(tmux, tools, opts.open, opts.side ?? "right", opts.origin!, env);

  let { origin, directory, task } = opts;
  checkOrigin(tmux, origin);
  let session: Session | undefined, agent: fleet.Agent | undefined;
  if (opts.home) {
    session = recentDetached(tmux, env);
    if (session) directory = session.root;
    else opts.pick = true;
  }
  if (opts.pick || opts["pick-session"] || opts["pick-agent"]) {
    if (inside && !origin && !opts.detach && !opts.ghostty) origin = currentOrigin(tmux);
    if (opts["pick-agent"]) agent = fleet.pick(socketPresent() ? fleet.agents(tmux, worktrees, env) : [], env);
    else {
      const choice = pickProject(tmux, tools, env, !!opts["pick-session"], origin);
      if (!choice) return;
      ({ origin, directory, session } = choice);
    }
  }
  if (opts["new-task"]) {
    if (origin) {
      const sid = origin.split("|")[1];
      const roots = [...server(tmux, env).values()].filter((s) => s.sid === sid);
      if (roots.length !== 1) fail("unknown originating project");
      directory = roots[0].root;
    }
    task = askTask(directory, env);
    if (!task) return;
  }

  let root: string;
  if (agent) ({ root, task } = agent);
  else [root, task] = projects.resolve(directory, task, worktrees, env);
  const gui = !!opts.ghostty || (!!current && !origin && !inside && !opts.detach);
  if (gui && process.platform !== "darwin" && !Bun.which("ghostty"))
    fail("open outside tmux or use --detach; Ghostty not found");
  let target: string;
  if (agent) {
    fleet.verify(tmux, agent, worktrees, env);
    target = agent.target;
  } else if (session) {
    // Never recreate a session that disappeared while the picker was open.
    const live = server(tmux, env).get(projects.identity(root));
    if (live?.sid !== session.sid || live.root !== session.root) fail("session changed; reopen the picker");
    target = session.sid;
  } else target = prepare(tmux, tools, root, task, env, origin, gui || !!opts.detach);

  const client = [tools.tmux, "-S", socket];
  if (opts.detach) console.log(projects.identity(root) + (task ? ":" + task : ""));
  else if (gui) {
    const launch = process.platform === "darwin" ? ["open", "-na", "Ghostty.app", "--args"] : ["ghostty"];
    output(
      [
        ...launch,
        "--config-default-files=false",
        "--config-file=" + join(profile, "ghostty.conf"),
        "-e",
        ...client,
        "attach-session",
        "-t",
        target,
      ],
      env,
    );
  } else if (origin || inside) {
    checkOrigin(client, origin);
    if (agent) return fleet.switchAgent(client, agent, origin!.split("|")[0], env);
    output([...client, "switch-client", ...(origin ? ["-c", origin.split("|")[0]] : []), "-t", target]);
  } else {
    // Replace the launcher, preserving the tty, job control and exit status.
    process.execve!(tools.tmux, [...client, "attach-session", "-t", target], env);
  }
}
