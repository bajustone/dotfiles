/** tmux addressing and provisioning. Never rely on a "current" pane inferred by tmux. */
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import * as pi from "./pi-profile.ts";
import * as projects from "./projects.ts";
import * as restore from "./restore.ts";
import { withLock } from "./lock.ts";
import {
  boundCommands,
  canonical,
  execute,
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

export const app = "nvim-source-first";
export const theme = join(profile, "source-first-mocha.json");
export const launchLock = join(state, "launch.lock");
export type Tools = Record<string, string>;
export type Session = { sid: string; root: string };
type Size = [string, string];
const newPair = () => randomBytes(16).toString("hex");

export function workspaceEnvironment(git: string) {
  const env = { ...process.env };
  // Git hooks, editors and other agents are not workspace destinations.
  for (const key of lines(output([git, "rev-parse", "--local-env-vars"]))) delete env[key];
  for (const key of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_/.test(key)) delete env[key];
  for (const key of [
    "TMUX",
    "TMUX_PANE",
    "TMUX_PLUGIN_MANAGER_PATH",
    "NVIM",
    "NVIM_APPNAME",
    "VIM",
    "VIMRUNTIME",
    "VIMINIT",
    "PI_CODING_AGENT",
    "PI_SESSION_FILE",
    "PI_SESSION_ID",
    "PI_INTERCOM_SESSION_ID",
    "PI_MODEL",
    "PI_PROVIDER",
    "PI_REASONING_LEVEL",
    "PI_CODING_AGENT_SESSION_DIR",
    "PI_PACKAGE_DIR",
    "SOURCE_FIRST_NATIVE_PI",
    "SOURCE_FIRST_PAIR",
    "SOURCE_FIRST_LEAD",
    "SOURCE_FIRST_KEEP",
    "SOURCE_FIRST_TAB_HOME",
    "SOURCE_FIRST_TAB_ID",
    "SOURCE_FIRST_TAB_NAME",
  ])
    delete env[key];
  return env;
}

export function socketPresent() {
  const info = lstatSync(socket, { throwIfNoEntry: false });
  if (info && !info.isSocket()) fail(`unexpected file at ${socket}`);
  return !!info;
}

export function server(tmux: string[], env: Env) {
  const sessions = new Map<string, Session>();
  if (!socketPresent()) return sessions;
  // Let tmux reclaim a stale socket; never unlink one or reconfigure a live server.
  if (output([...tmux, "start-server", ";", "show-options", "-gqv", "@source-first-profile"], env) !== "1")
    fail("refusing to reuse an unrelated or incompatible server");
  const fmt = "#{session_name}\t#{session_id}\t#{?@sf-root,#{@sf-root},#{session_path}}";
  const result = execute([...tmux, "list-sessions", "-F", fmt], env);
  for (const row of lines(result.stdout.replace(/\n$/, ""))) {
    const [name, sid, root] = row.split("\t");
    if (root && isAbsolute(root) && projects.identity(root) === name) sessions.set(name, { sid, root });
  }
  return sessions;
}

function findWindow(tmux: string[], sid: string, project: string, task: string | undefined, env: Env) {
  const fmt = "#{window_id}\t#{@sf-task}\t#{@sf-project}\t#{window_active}\t#{window_name}";
  const matches: string[] = [];
  for (const row of lines(output([...tmux, "list-windows", "-t", sid, "-F", fmt], env))) {
    const [wid, tag, owner, active, title] = row.split("\t");
    if (owner && owner !== project) {
      if (tag === task || title === task || (!task && active === "1"))
        fail("task window belongs to another project");
    } else if (!task) {
      if (active === "1") return { wid, selected: tag };
    } else if (tag === task || (!tag && task === "main" && title === task)) {
      matches.push(wid);
    } else if (title === task) fail(`window name already in use: ${task}`);
  }
  if (matches.length > 1) fail(`ambiguous task ${task}`);
  return { wid: matches[0], selected: task };
}

// The pair is a routing identity, not a secret. Keep it on the pane command
// (not tmux -e) so respawn preserves it but unrelated shells never inherit it.
export function editor(tools: Tools, name: string, task: string, pair: string) {
  return [
    "/usr/bin/env",
    "SOURCE_FIRST_PAIR=" + pair,
    "SOURCE_FIRST_KEEP=" + restore.place(name, task),
    "NVIM_APPNAME=" + app,
    tools.nvim,
    "-u",
    join(profile, "nvim/init.lua"),
    ".",
  ];
}
export function saved(name: string, task: string) {
  const path = join(state, "pi", task === "main" ? name : name + "." + task);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}
export function conversation(tools: Tools, name: string, task: string, pair: string, extra: string[] = []) {
  return [
    "/usr/bin/env",
    "SOURCE_FIRST_PAIR=" + pair,
    // /new clears Pi’s session name, not the task that owns this pane.
    "SOURCE_FIRST_LEAD=" + name + "/" + task,
    ...extra,
    tools.pi,
    "--session-dir",
    saved(name, task),
    "--name",
    name + "/" + task,
    "--theme",
    theme,
    "--use-theme",
    "source-first-mocha",
    ...pi.args(process.env),
  ];
}

function screen(tmux: string[], origin: string | undefined): Size {
  let width = process.stdout.columns,
    height = process.stdout.rows;
  if (origin) {
    const fmt = "#{client_name}|#{client_width}|#{client_height}";
    const client = origin.split("|")[0];
    const row = lines(output([...tmux, "list-clients", "-F", fmt])).find((row) => row.startsWith(client + "|"));
    if (!row) fail("originating client or pane changed; reopen the picker");
    [, width, height] = row.split("|").map(Number);
  } else if (!process.stdout.isTTY) return ["160", "46"];
  return [String(Math.max(width, 80)), String(Math.max(height - 1, 24))];
}

// At compact widths, leave both the source and the prompt room for their
// warnings. Apply this only at creation, never to a user's resized panes.
function splitSize(columns: number, pi: boolean) {
  return columns < 120 ? "50%" : pi ? "36%" : "64%";
}

/** Start the other Pi tabs of a task where Pi itself keeps them, each with its own conversation. */
function park(tmux: string[], tools: Tools, name: string, task: string, pair: string, home: string, cwd: string, tabs: restore.Tab[], env: Env) {
  const [width, height] = output(
    [...tmux, "display-message", "-p", "-t", home + ".right", "#{pane_width} #{pane_height}"], env,
  ).split(" ");
  const session = "=__sf_tabs_" + pair + ":";
  for (const [i, tab] of tabs.entries()) {
    const id = newPair();
    const extra = ["SOURCE_FIRST_TAB_HOME=" + home, "SOURCE_FIRST_TAB_ID=" + id, "SOURCE_FIRST_TAB_NAME=" + tab.name];
    output(
      [
        ...tmux,
        ...(i ? ["new-window", "-d", "-t", session] : ["new-session", "-d", "-s", "__sf_tabs_" + pair, "-x", width, "-y", height]),
        "-n",
        "tab-" + id,
        "-c",
        cwd.replaceAll("#", "##"),
        "-e",
        "PATH=" + env.PATH,
        ...conversation(tools, name, task, pair, extra),
        "--session-id",
        tab.id,
        ...(i ? [] : [";", "set-option", "-t", session, "@sf-tabs-home", home]),
      ],
      env,
    );
  }
}

/** Create a task window with its Neovim and Pi, showing what they showed when it was last open. */
function create(
  tmux: string[], tools: Tools, root: string, name: string, tag: string, env: Env, [cols, rows]: Size, sid?: string,
) {
  const pair = newPair(),
    saved = restore.task(name, tag),
    shown = saved?.tabs.find((tab) => tab.shown);
  const piCommand = [
    ...conversation(tools, name, tag, pair, shown?.name ? ["SOURCE_FIRST_TAB_NAME=" + shown.name] : []),
    // Recreates an unsent conversation under the same ID, so that its draft finds it.
    ...(shown ? ["--session-id", shown.id] : saved ? ["--continue"] : []),
  ];
  const path = projects.checkout(root, tag, worktrees, env, true);
  // The exact names address creation. Stable IDs address everything afterwards.
  const place = sid ? ["new-window", "-d", "-t", sid + ":"] : ["new-session", "-d", "-s", name, "-x", cols, "-y", rows];
  const window = (sid ?? "=" + name) + ":=" + tag;
  const cwd = path.replaceAll("#", "##");
  const target = output(
    [
      ...tmux,
      ...place,
      "-P",
      "-F",
      "#{session_id}:#{window_id}",
      "-n",
      tag,
      "-c",
      cwd,
      "-e",
      "PATH=" + env.PATH,
      ...editor(tools, name, tag, pair),
      ";",
      "set-option",
      "-t",
      window,
      "@sf-root",
      root,
      ";",
      "set-option",
      "-w",
      "-t",
      window,
      "@sf-task",
      tag,
      ";",
      "set-option",
      "-w",
      "-t",
      window,
      "@sf-project",
      name,
      ";",
      "set-option",
      "-w",
      "-t",
      window,
      "@sf-pair",
      pair,
      ";",
      "set-option",
      "-p",
      "-t",
      window,
      "@sf-role",
      "SOURCE",
      ";",
      "split-window",
      "-dh",
      "-l",
      splitSize(Number(cols), true),
      "-t",
      window,
      "-c",
      cwd,
      ...piCommand,
      ";",
      "set-option",
      "-p",
      "-t",
      window + ".right",
      "@sf-role",
      "PI",
    ],
    env,
  );
  if (saved)
    // The task is open and usable by now. Whatever cannot come back must not take it away.
    try {
      const others = saved.tabs.filter((tab) => tab !== shown);
      if (others.length && shown) park(tmux, tools, name, tag, pair, target, path, others, env);
      restore.arrange(tmux, env, target, saved, path);
    } catch (error) {
      console.error(`source-first: ${tag} is open, but not all of it came back: ${error instanceof Error ? error.message : error}`);
    }
  return target;
}

export function prepare(
  tmux: string[],
  tools: Tools,
  root: string,
  task: string | undefined,
  env: Env,
  origin: string | undefined,
  fixedSize: boolean,
) {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  return withLock(launchLock, () => {
    checkOrigin(tmux, origin);
    const name = projects.identity(root);
    const existing = server(tmux, env).get(name);
    if (existing) {
      if (existing.root !== root) fail("project path mismatch");
      const { wid, selected } = findWindow(tmux, existing.sid, name, task, env);
      if (wid) {
        const target = existing.sid + ":" + wid;
        if (selected) projects.checkout(root, selected, worktrees, env, false);
        const roles = lines(output([...tmux, "list-panes", "-t", target, "-F", "#{@sf-role}#{pane_dead}"], env));
        if (selected && !(roles.includes("SOURCE0") && roles.includes("PI0")))
          console.error(
            "source-first: Pi or Neovim is closed or exited; Ctrl-S | reopens a closed one, Ctrl-S r restarts an exited one",
          );
        return target;
      }
    }
    const size: Size = fixedSize ? ["160", "46"] : screen(tmux, origin);
    if (existing || task) return create(tmux, tools, root, name, task ?? "main", env, size, existing?.sid);

    // The whole project was closed, so all of its windows come back.
    const windows = restore.project(name, root);
    const missing = ({ task }: restore.Window) => task && task !== "main" && !isDir(join(worktrees, name, task));
    const first = windows.find((window) => window.task && !missing(window)) ?? { task: "main", active: true };
    const target = create(tmux, tools, root, name, first.task, env, size);
    const [sid] = target.split(":");
    let active = target;
    for (const window of windows) {
      if (window === first || missing(window)) continue;
      try {
        const opened = window.task
          ? create(tmux, tools, root, name, window.task, env, size, sid)
          : restore.plain(tmux, env, sid, window, root);
        if (window.active) active = opened;
      } catch (error) {
        console.error(`source-first: could not reopen ${window.name}: ${error instanceof Error ? error.message : error}`);
      }
    }
    output([...tmux, "select-window", "-t", active], env);
    return active;
  });
}

const unpaired = "Pi is open, but this Neovim predates pairing. To share source: :qa, Ctrl-S x, then Ctrl-S | e";

export function taskWindow(tmux: string[], target: string, env: Env) {
  const fields = [
    "session_id",
    "session_name",
    "@sf-root",
    "@sf-project",
    "@sf-task",
    "@sf-pair",
    "pane_id",
    "@sf-role",
    "@sf-context",
    "pane_start_path",
    "pane_width",
    "@sf-session",
  ];
  const fmt = fields.map((field) => "#{" + field + "}").join("\t");
  const panes = lines(output([...tmux, "list-panes", "-t", target, "-F", fmt], env)).map((line) => {
    const values = line.split("\t");
    if (values.length !== fields.length) fail("unexpected task metadata");
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  });
  const first = panes[0],
    name = first.session_name,
    task = first["@sf-task"];
  if (!task) fail("Pi and Neovim belong to a task window; Ctrl-S o opens a new task");
  const [root] = projects.resolve(first["@sf-root"], task, worktrees, env);
  if (projects.identity(root) !== name || name !== first["@sf-project"])
    fail("this window no longer matches its project");
  const path = projects.checkout(root, task, worktrees, env, false);
  if (panes.some((p) => p["@sf-role"] && p.pane_start_path !== path))
    fail("a pane here belongs to another task; swap it back first");
  // Before the pair was recorded on the window, the live lead published it.
  const known =
    first["@sf-pair"] || panes.find((p) => p["@sf-role"] === "PI")?.["@sf-context"].split(":")[0] || "";
  const pair = /^[0-9a-f]{32}$/.test(known) ? known : newPair();
  return {
    panes,
    first,
    name,
    task,
    path,
    pair,
    legacy: pair !== known && panes.some((p) => p["@sf-role"] === "SOURCE"),
  };
}

export function reopen(tmux: string[], tools: Tools, program: string, side: string, origin: string, env: Env) {
  const [client, sid, wid, pane] = origin.split("|");
  try {
    withLock(launchLock, () => {
      checkOrigin(tmux, origin);
      const { panes, first, name, task, path, pair, legacy } = taskWindow(tmux, wid, env);
      if (first.session_id !== sid) fail("this window no longer matches its project");
      const role = program === "pi" ? "PI" : "SOURCE";
      const found = panes.filter((p) => p["@sf-role"] === role);
      if (found.length > 1) fail(`this window has more than one ${role} pane`);
      if (found.length) {
        output([...tmux, "select-pane", "-t", found[0].pane_id], env);
        return;
      }
      const last = first["@sf-session"];
      const resume = isAbsolute(last) && isFile(last) ? ["--session", last] : ["--continue"];
      const command =
        program === "pi" ? [...conversation(tools, name, task, pair), ...resume] : editor(tools, name, task, pair);
      const width = Number(panes.find((p) => p.pane_id === pane)?.pane_width);
      const size = side === "below" ? "50%" : splitSize(width, program === "pi");
      checkOrigin(tmux, origin);
      output(
        [
          ...tmux,
          "split-window",
          side === "right" ? "-h" : "-v",
          "-l",
          size,
          "-t",
          pane,
          "-c",
          path.replaceAll("#", "##"),
          "-e",
          "PATH=" + env.PATH,
          ...command,
          ";",
          "set-option",
          "-p",
          "@sf-role",
          role,
          ";",
          "set-option",
          "-w",
          "@sf-pair",
          pair,
        ],
        env,
      );
      if (legacy) throw new Error(unpaired);
    });
  } catch (error) {
    // Menu launches have no terminal. Quote literal # to avoid tmux expansion.
    const message = error instanceof Error ? error.message : String(error);
    if (client)
      execute([...tmux, "-N", "display-message", "-d", "6000", "-c", client, message.replaceAll("#", "##")], env);
    throw error;
  }
}

export function currentSocket() {
  return (process.env.TMUX || "").replace(/,[^,]*,[^,]*$/, "");
}

function claim(shell: string, args: string[]) {
  const pane = process.env.TMUX_PANE,
    git = Bun.which("git"),
    binary = Bun.which("tmux");
  if (!currentSocket() || !pane || !git || !binary || !Bun.which("pi") || canonical(currentSocket()) !== socket)
    return;
  const env = workspaceEnvironment(git),
    tmux = [binary, "-u", "-S", socket];
  // A typed Pi must replace the pane's own shell; the link verifies its PID.
  if (output([...tmux, "display-message", "-p", "-t", pane, "#{?@sf-task,#{pane_pid},}"]) !== shell) return;
  return withLock(
    launchLock,
    () => {
      const { panes, name, task, path, pair, legacy } = taskWindow(tmux, pane, env);
      if (panes.some((p) => p["@sf-role"] === "PI" && p.pane_id !== pane)) return;
      if (process.cwd() !== path || panes.find((p) => p.pane_id === pane)?.pane_start_path !== path)
        fail(`this shell is not in, or did not start in, ${path}`);
      const session = args.some((arg) => pi.SESSIONS.includes(arg)) ? [] : ["--session-dir", saved(name, task)];
      output(
        [
          ...tmux,
          "set-option",
          "-p",
          "-t",
          pane,
          "@sf-role",
          "PI",
          ";",
          "set-option",
          "-pu",
          "-t",
          pane,
          "remain-on-exit",
          ";",
          "set-option",
          "-w",
          "-t",
          pane,
          "@sf-pair",
          pair,
        ],
        env,
      );
      if (legacy) console.error(unpaired);
      return ["SOURCE_FIRST_PAIR=" + pair, "SOURCE_FIRST_LEAD=" + name + "/" + task, ...session];
    },
    false,
  );
}

export function typedPi(shell: string, args: string[]) {
  boundCommands(4800);
  const added = pi.typed(args, theme);
  if (!added.length) return;
  let joined: string[] | undefined;
  try {
    joined = claim(shell, args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.error("source-first: so this Pi is not linked to the task");
  }
  console.log([...(joined ?? []), ...added].join("\n"));
}

export function clients(tmux: string[]) {
  return lines(output([...tmux, "list-clients", "-F", "#{client_name}|#{session_id}|#{window_id}|#{pane_id}"]));
}

export function checkOrigin(tmux: string[], origin?: string) {
  if (origin && !clients(tmux).includes(origin)) fail("originating client or pane changed; reopen the picker");
}

export function currentOrigin(tmux: string[]) {
  const matches = clients(tmux).filter((row) => row.split("|").at(-1) === process.env.TMUX_PANE);
  if (matches.length !== 1) fail("cannot identify the current client; focus this pane in one client");
  return matches[0];
}
