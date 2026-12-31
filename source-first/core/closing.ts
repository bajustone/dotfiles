// Close one session only after naming what would be lost.
import subprocess from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import * as fleet from "./fleet.ts";
import * as picker from "./picker.ts";
import { remember } from "./restore.ts";

const parkingName = /^__sf_tabs_[0-9a-f]{32}$(?![\s\S])/;
const parkingSession = "#{m/r:^__sf_tabs_[0-9a-f]{32#}$,#{session_name}}";
// The sessions that hold the other Pi tabs of this project's tasks.
const parkedTabs =
  "#{W:#{?#{&&:#{m/r:^[0-9a-f]{32#}$,#{@sf-pair}},#{N/s:__sf_tabs_#{@sf-pair}}},__sf_tabs_#{@sf-pair} ,}}";
const stale = "source-first: session changed; reopen the picker";

// When parking exists, tmux's native detach-on-destroy off can select a
// parking session. Move attached clients to the freshest public session first.
function killProject(sid: string, name: string) {
  const fallback =
    `#{s/ .*//:#{S/tr:#{?#{||:#{==:#{session_id},${sid}},${parkingSession}},,#{session_id} }}}`;
  const move =
    `#{L:#{?#{&&:#{==:#{client_session},${name}},${fallback}},switch-client -E -c #{q:client_name} -t ${fallback}; ,}}`;
  return `if-shell -F '#{S:#{?${parkingSession},1,}}' {
    run-shell -C "${move}set-option -t '${sid}:' detach-on-destroy on ; kill-session -t '${sid}'"
  } { set-option -t '${sid}:' detach-on-destroy off ; kill-session -t '${sid}' }`;
}

export const SHELLS = ["zsh", "bash", "sh", "fish", "login"];
export const UNSAVED =
  'json_encode(map(filter(getbufinfo({"bufmodified":1}),{_,b->index(["","acwrite"],getbufvar(b.bufnr,"&buftype"))>=0}),{_,b->b.name}))';
export function descendants(pids: string[]): string[] {
  const result = subprocess.spawnSync("ps", ["-axo", "pid=,ppid="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("source-first: cannot inspect running processes");
  const table = new Map<string, string[]>();
  for (const line of result.stdout.trim().split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/);
    if (!pid || !parent) continue;
    if (!table.has(parent)) table.set(parent, []);
    table.get(parent)!.push(pid);
  }
  const found = [...pids],
    seen = new Set(found);
  // A process-table race or malformed ps output must not form an endless cycle.
  for (let i = 0; i < found.length; i++)
    for (const child of table.get(found[i]) ?? [])
      if (!seen.has(child)) {
        seen.add(child);
        found.push(child);
      }
  return found;
}
function children(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}
export function unsaved(
  tools: Record<string, string>,
  pids: string[],
  env: NodeJS.ProcessEnv,
): [string[], number] {
  const names: string[] = [];
  let silent = 0;
  const bases = env.XDG_RUNTIME_DIR
    ? [env.XDG_RUNTIME_DIR]
    : children(tmpdir())
        .filter((name) => name.startsWith("nvim."))
        .flatMap((name) => children(join(tmpdir(), name)).map((child) => join(tmpdir(), name, child)));
  const sockets = bases.flatMap((base) => children(base).map((name) => [name, join(base, name)] as const));
  for (const pid of descendants(pids))
    for (const [name, socket] of sockets) {
      if (!name.endsWith(`.${pid}.0`)) continue;
      const answer = subprocess.spawnSync(tools.nvim, ["--server", socket, "--remote-expr", UNSAVED], {
        env,
        timeout: 2000,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      if (answer.error) {
        silent++;
        continue;
      }
      try {
        const decoded: unknown = JSON.parse(answer.stdout || answer.stderr);
        if (!Array.isArray(decoded) || !decoded.every((name) => typeof name === "string"))
          throw new Error("invalid reply");
        names.push(...decoded.map((name) => basename(name) || "unnamed buffer"));
      } catch {
        silent++;
      }
    }
  return [names, silent];
}
/** Have the editor write down what it shows. Its unsaved text is gone once its window is. */
function keep(tools: Record<string, string>, server: string, env: NodeJS.ProcessEnv) {
  const answer = subprocess.spawnSync(tools.nvim, ["--server", server, "--remote-expr", "v:lua.SourceFirstKeep()"], {
    env, timeout: 2000, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  return !answer.error && (answer.stdout || answer.stderr || "").trim() === "kept";
}
export function losses(
  tmux: string[],
  tools: Record<string, string>,
  sid: string,
  root: string,
  store: string,
  env: NodeJS.ProcessEnv,
  parked: string[] = [],
): [string, string][] {
  const fmt = "#{pane_dead}\t#{pane_pid}\t#{@sf-role}\t#{pane_current_command}\t#{@sf-keeps}\t#{@sf-server}";
  const list = (target: string, scope: string[]) =>
    subprocess.spawnSync(tmux[0], [...tmux.slice(1), "-N", "list-panes", ...scope, "-t", target, "-F", fmt], {
      env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    });
  const result = list(sid, ["-s"]);
  if (result.error || result.status !== 0) throw new Error("source-first: session changed; reopen the picker");
  const alive = (rows: string) => rows.split("\n").filter((row) => row.startsWith("0\t")).map((row) => row.split("\t").slice(1));
  const live = alive(result.stdout);
  const tabs = parked.flatMap((name) => alive(list("=" + name + ":", ["-s"]).stdout ?? ""));
  if (!live.length && !tabs.length) return [];
  // An editor that kept its files answers for them. Only the others can lose something.
  const kept = new Set(live.filter(([, role, , keeps, server]) => role === "SOURCE" && keeps && server && keep(tools, server, env)));
  const lines: [string, string][] = [],
    [names, silent] = unsaved(tools, live.filter((pane) => !kept.has(pane)).map(([pid]) => pid), env);
  if (names.length) lines.push(["#fab387", "Not saved: " + picker.safe(names.join(", "))]);
  if (silent) lines.push(["#fab387", "Neovim did not answer, so it may have unsaved files"]);
  const unknown: string[] = [];
  let remaining = false;
  // A finished lead can leave children running, so its state alone never hides them.
  const fleetAgents = fleet.agents(tmux, store, env);
  for (const agent of fleetAgents) {
    if (agent.session !== sid || !fleet.STATES.includes(agent.state)) continue;
    const busy = ["working", "waiting"].includes(agent.state),
      active = !["-", "0"].includes(agent.children);
    if (agent.children === "-") unknown.push(agent.task);
    if (active) remaining = true;
    if (!busy && !active) continue;
    const doing = agent.state === "waiting" ? "waiting for you" : busy ? agent.state : `lead ${agent.state}`;
    lines.push(["#fab387", `Stops Pi, ${doing} in ${agent.task}${active ? ` · ${agent.children} active` : ""}`]);
  }
  for (const agent of fleetAgents)
    if (agent.session === sid && agent.background && agent.background !== "error")
      lines.push(["#fab387", `Stops another Pi tab, ${agent.background === "waiting" ? "waiting for you" : agent.background} in ${agent.task}`]);
  // Closing stops Pi, not necessarily its children.
  if (remaining) lines.push(["#bac2de", "Active child jobs may continue."]);
  if (unknown.length) lines.push(["#bac2de", "Child activity unknown in " + unknown.join(", ")]);
  const others = [
    ...new Set(
      live
        .filter(([, role, command]) => !["PI", "SOURCE"].includes(role) && !SHELLS.includes(command))
        .map(([, , command]) => command),
    ),
  ].sort();
  if (others.length) lines.push(["#cdd6f4", "Also stops: " + picker.safe(others.join(", "))]);
  const pis = [...live.filter(([, role]) => role === "PI"), ...tabs];
  // Programs from before this feature cannot keep anything.
  if (pis.some(([, , , keeps]) => !keeps)) lines.push(["#bac2de", "Unsent Pi drafts are lost. Conversations, branches and saved files stay."]);
  if (live.some((pane) => pane[1] === "SOURCE" && !kept.has(pane))) lines.push(["#bac2de", "Neovim opens without the files it shows now."]);
  return [...lines, ["#bac2de", "The rest comes back when you open this project again."]];
}
export function close(
  tmux: string[],
  tools: Record<string, string>,
  sid: string,
  root: string,
  store: string,
  env: NodeJS.ProcessEnv,
  name: string,
  here: boolean,
  last: boolean,
): boolean {
  if (!/^[a-zA-Z0-9_-]+$(?![\s\S])/.test(name) || parkingName.test(name))
    throw new Error("source-first: unsupported session name");
  if (!/^\$[0-9]+$(?![\s\S])/.test(sid)) throw new Error(stale);
  const target = sid + ":";
  const run = (...args: string[]) =>
    subprocess.spawnSync(tmux[0], [...tmux.slice(1), "-N", ...args], { env, encoding: "utf8" });
  let asked: [string, string][] | undefined,
    tabs: string[];
  while (true) {
    const parked = run("display-message", "-p", "-t", target, parkedTabs);
    if (parked.error || parked.status !== 0) throw new Error(stale);
    tabs = parked.stdout.split(/\s+/).filter((name) => parkingName.test(name));
    const lines = losses(tmux, tools, sid, root, store, env, tabs);
    if (!lines.length || JSON.stringify(lines) === JSON.stringify(asked)) break;
    asked = lines;
    const where: [string, string][] = here
      ? [
          [
            "#bac2de",
            "You are in this session. " +
              (last
                ? "It is the last one, so this window leaves Source First."
                : "This window moves to another open one."),
          ],
        ]
      : [];
    if (
      !picker.confirm(
        "close session",
        picker.safe(basename(root)),
        picker.pathLabel(root),
        [...lines, ...where],
        env,
      )
    )
      return false;
  }
  remember(tmux, env, [name]);
  const result = run(
    "if-shell", "-F", "-t", target, `#{==:#{session_name},${name}}`, killProject(sid, name), "display-message -p stale",
  );
  if (result.error || result.status !== 0 || result.stdout) throw new Error(stale);
  // Pi keeps its drafts as it goes. The other tabs belong to nobody now.
  for (const tab of tabs) run("kill-session", "-t", "=" + tab);
  return true;
}
