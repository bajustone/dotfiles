// Read live task leads without creating a server or sending input.
import subprocess from "node:child_process";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import * as picker from "./picker.ts";
import * as projects from "./projects.ts";

export const STATES = ["idle", "working", "waiting", "done", "error", "stopped"];
export const FIELDS = [
  "session_id",
  "window_id",
  "session_name",
  "@sf-project",
  "@sf-task",
  "@sf-root",
  "@sf-role",
  "pane_id",
  "pane_pid",
  "pane_dead",
  "pane_start_path",
  "@sf-context",
  "@sf-owner",
  "@sf-window",
  "@sf-pid",
  "@sf-state",
  "@sf-children",
  "@sf-plain",
  "@sf-pair",
  "@sf-background",
  "@sf-tabs-home",
  "@sf-tab-owner",
  "window_name",
  "window_panes",
];
// Most urgent state of a task's parked Pi tabs, as published by pi/tab-host.ts.
const BACKGROUND = ["waiting", "error", "working"];
export class Agent {
  constructor(
    public session: string,
    public window: string,
    public project: string,
    public task: string,
    public root: string,
    public pane = "",
    public pid = "",
    public dead = "",
    public context = "",
    public state = "missing",
    public children = "-",
    public background = "",
  ) {}
  get target(): string {
    return `${this.session}:${this.window}`;
  }
  get identity(): Agent {
    return new Agent(
      this.session,
      this.window,
      this.project,
      this.task,
      this.root,
      this.pane,
      this.pid,
      this.dead,
      this.context,
      "",
      "",
    );
  }
}
export function validContext(token: string, pid: string): boolean {
  return /^[0-9a-f]{32}:([0-9]+):[a-zA-Z0-9]{6}$(?![\s\S])/.exec(token)?.[1] === pid;
}
export function panes(tmux: string[], env: NodeJS.ProcessEnv): Map<string, string>[] {
  const nonce = randomBytes(16).toString("hex");
  const fmt = [nonce, ...FIELDS.map((field) => "#{" + field + "}"), nonce].join("\t");
  const result = subprocess.spawnSync(
    tmux[0],
    [
      ...tmux.slice(1),
      "-N",
      "-u",
      "show-options",
      "-gqv",
      "@source-first-profile",
      ";",
      "list-panes",
      "-a",
      "-F",
      fmt,
    ],
    { env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) throw new Error(`source-first: cannot read the task server: ${result.error.message}`);
  if (result.status !== 0) {
    if (result.stderr.startsWith("no server running")) return [];
    throw new Error("source-first: cannot read the task server: " + picker.repr(result.stderr.trim()));
  }
  const [profile, ...rows] = result.stdout.split("\n");
  if (profile !== "1") throw new Error("source-first: refusing to read an unrelated or incompatible server");
  return rows.flatMap((row) => {
    const [first, ...values] = row.split("\t");
    return first === nonce && values.length === FIELDS.length + 1 && values.at(-1) === nonce
      ? [new Map(FIELDS.map((field, i) => [field, values[i]]))]
      : [];
  });
}
const checkoutOf = (agent: Agent, store: string) =>
  agent.task === "main" ? agent.root : join(store, agent.project, agent.task);
/** Whether a pane is this task's own parked tab, by the same rules as pi/tab-host.ts. */
function parked(pane: Map<string, string>, agent: Agent, pair: string, store: string): boolean {
  const get = (key: string) => pane.get(key) ?? "";
  if (
    !/^[0-9a-f]{32}$(?![\s\S])/.test(pair) ||
    get("session_name") !== "__sf_tabs_" + pair ||
    get("window_panes") !== "1" ||
    get("@sf-project") ||
    get("@sf-task") ||
    get("pane_start_path") !== checkoutOf(agent, store)
  )
    return false;
  // A starting tab has only its generated window name until Pi registers.
  if (!get("@sf-tab-owner")) return !get("@sf-role") && /^tab-[0-9a-f]{32}$(?![\s\S])/.test(get("window_name"));
  const [group, pid, id, extra] = get("@sf-tab-owner").split(":");
  return (
    get("@sf-role") === "PI-PARKED" &&
    group === pair &&
    pid === get("pane_pid") &&
    /^[0-9a-f]{32}$(?![\s\S])/.test(id ?? "") &&
    extra === undefined
  );
}
export function lead(agent: Agent, records: Map<string, string>[], store: string): Agent {
  const leads = records.filter((pane) => pane.get("@sf-role") === "PI");
  if (leads.length !== 1)
    return Object.assign(
      new Agent(agent.session, agent.window, agent.project, agent.task, agent.root),
      agent,
      leads.length ? { state: "ambiguous" } : {},
    );
  const pane = leads[0],
    get = (key: string) => pane.get(key) ?? "";
  agent = Object.assign(new Agent(agent.session, agent.window, agent.project, agent.task, agent.root), agent, {
    pane: get("pane_id"),
    pid: get("pane_pid"),
    dead: get("pane_dead"),
    context: get("@sf-context"),
    state: "unavailable",
  });
  if (get("pane_start_path") !== checkoutOf(agent, store)) {
    agent.state = "ambiguous";
    return agent;
  }
  if (agent.dead !== "0") {
    agent.state = "exited";
    return agent;
  }
  if (
    get("@sf-owner") === agent.context &&
    validContext(agent.context, agent.pid) &&
    ["", agent.window].includes(get("@sf-window")) &&
    ["", agent.pid].includes(get("@sf-pid")) &&
    STATES.includes(get("@sf-state"))
  ) {
    agent.state = get("@sf-state");
    agent.children = /^(0|[1-9][0-9]{0,3})$(?![\s\S])/.test(get("@sf-children")) ? get("@sf-children") : "-";
    if (
      get("@sf-window") === agent.window &&
      get("@sf-pid") === agent.pid &&
      agent.context.startsWith(get("@sf-pair") + ":") &&
      BACKGROUND.includes(get("@sf-background"))
    )
      agent.background = get("@sf-background");
  }
  return agent;
}
export function agents(tmux: string[], store: string, env: NodeJS.ProcessEnv, warn = false): Agent[] {
  const windows = new Map<string, [Agent, Map<string, string>[]]>(),
    others: Map<string, string>[] = [],
    skipped = new Set<string>();
  for (const pane of panes(tmux, env)) {
    const get = (key: string) => pane.get(key) ?? "";
    const root = get("@sf-root"),
      project = get("@sf-project"),
      task = get("@sf-task");
    if (
      isAbsolute(root) &&
      projects.identity(root) === project &&
      project === get("session_name") &&
      /^[a-z][a-z0-9_-]{0,31}$(?![\s\S])/.test(task)
    ) {
      const agent = new Agent(get("session_id"), get("window_id"), project, task, root);
      const key = JSON.stringify(agent);
      if (!windows.has(key)) windows.set(key, [agent, []]);
      windows.get(key)![1].push(pane);
    } else if (get("@sf-plain") !== "1") others.push(pane);
  }
  // Parking panes can precede their task in the listing. Resolve each home once by exact session:window.
  const homes = new Map<string, { agent: Agent; pair: string }>();
  for (const [agent, records] of windows.values())
    homes.set(agent.target, { agent, pair: records[0].get("@sf-pair") ?? "" });
  const live = new Set<string>();
  for (const pane of others) {
    const home = homes.get(pane.get("@sf-tabs-home") ?? "");
    if (!home || !parked(pane, home.agent, home.pair, store)) skipped.add(pane.get("window_id") ?? "");
    else if (pane.get("@sf-tab-owner") && pane.get("pane_dead") === "0") live.add(home.agent.target);
  }
  if (warn && skipped.size)
    console.error(
      `source-first: ${skipped.size} older or unrecognised window(s) not shown; inspect with Ctrl-S w`,
    );
  const found = Array.from(windows.values(), ([agent, records]) => lead(agent, records, store));
  const counts = new Map<string, number>();
  for (const agent of found) {
    const key = JSON.stringify([agent.project, agent.task]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return found.map((agent) => {
    if (counts.get(JSON.stringify([agent.project, agent.task])) !== 1) {
      agent.state = "ambiguous";
      agent.children = "-";
      agent.background = "";
    }
    // The label can outlive the tabs it described.
    if (!live.has(agent.target)) agent.background = "";
    return agent;
  });
}
export function rows(found: Agent[]): string[] {
  const width = Math.max(...found.map((agent) => Array.from(agent.task).length));
  return found.map(
    (agent) =>
      `${agent.state.padEnd(11)}  ${agent.children.padStart(6)}  ${agent.task.padEnd(width)}  ${agent.project.slice(-4)}  ${picker.repr(agent.root)}${agent.background && `  parked tab ${agent.background}`}`,
  );
}
export function show(found: Agent[]): void {
  if (!found.length) {
    console.log("No live Source First tasks.");
    return;
  }
  console.log("LEAD         ACTIVE  TASK · CHECKOUT · PROJECT");
  console.log(rows(found).join("\n"));
}
const leadMarks: Record<string, string> = { waiting: "?", error: "⊗", working: "◐", done: "●", stopped: "■", idle: "○", exited: "■" };

export function pickerRows(found: readonly Agent[], cells: number): { heading?: string; lines: string[] } {
  const { muted, subtle, text } = picker.palette;
  const detail = (agent: Agent) => agent.project.slice(-4) + " · " + picker.pathLabel(agent.root);
  const project = (agent: Agent) => picker.safe(basename(agent.root) || agent.root);
  const paneIssue = (state: string) => state === "ambiguous" || state === "missing";
  if (cells < 72) return {
    lines: found.map((agent) => {
      const [status, color] = paneIssue(agent.state)
        ? [agent.state + " Pi pane", picker.leadColor(agent.state)] : picker.activity([agent]);
      return picker.row(`${agent.task} · ${project(agent)}`, status, color, detail(agent), cells);
    }),
  };
  const leadCells = 21, activeCells = 6, placeCells = cells - leadCells - activeCells;
  const heading = picker.paint("Lead".padEnd(leadCells) + "Project / task".padEnd(placeCells) + "Active", muted);
  return {
    heading,
    lines: found.map((agent) => {
      let lead = agent.state;
      if (paneIssue(lead)) lead += " Pi pane";
      else if (lead === "unavailable") lead = "status unavailable";
      else if (lead === "waiting") lead = "needs you";
      else if ((agent.children !== "0" || agent.background) && ["idle", "done", "stopped"].includes(lead)) lead = "lead " + lead;
      const mark = leadMarks[agent.state];
      if (mark) lead = `${mark} ${lead}`;
      const name = project(agent), task = agent.task;
      const taskCells = Math.min(picker.width(task), Math.max(placeCells - picker.width(name) - 5, Math.floor(placeCells / 2)));
      const place = picker.fit(name, placeCells - taskCells - 5) + " / " + picker.fit(task, taskCells);
      const active = agent.children === "-" ? "?" : agent.children;
      const background = agent.background && `${leadMarks[agent.background]} parked tab ${agent.background}`;
      return picker.paint(lead, picker.leadColor(agent.state)) + " ".repeat(leadCells - picker.width(lead)) +
        place + " ".repeat(placeCells - picker.width(place)) +
        picker.paint(active.padStart(activeCells), active === "?" || active === "0" ? muted : text) +
        "\n" + (background && picker.paint(background, picker.leadColor(agent.background))) +
        " ".repeat(leadCells - picker.width(background)) + picker.paint(picker.fit(detail(agent), cells - leadCells), subtle);
    }),
  };
}
export function pick(found: Agent[], env: NodeJS.ProcessEnv): Agent {
  if (!Bun.which("fzf", { PATH: env.PATH }))
    throw new Error("source-first: task search needs fzf; use --fleet to list tasks");
  if (!found.length) throw new Error("source-first: no live tasks; open a project first");
  const urgent = (agent: Agent) => [agent.state, agent.background].some((state) => ["waiting", "error"].includes(state));
  found = [...found].sort((a, b) => Number(urgent(b)) - Number(urgent(a)));
  const cells = picker.room();
  const { heading, lines } = pickerRows(found, cells);
  const [chosen] = picker.pick(
    heading ? "Agent fleet" : "agent fleet",
    heading ? "Switches task, sends nothing" : "Ctrl-S f · switch task",
    "Switch task…",
    lines,
    env,
    heading ? "↑ ↓ move   Enter go there" : undefined,
    false,
    0,
    heading,
  );
  if (chosen === null) throw new Error("source-first: unknown task selection");
  const agent = found[chosen];
  if (["ambiguous", "missing"].includes(agent.state))
    throw new Error(`source-first: ${agent.state} Pi pane for task ${agent.task}; inspect it with Ctrl-S w`);
  return agent;
}
export function verify(tmux: string[], agent: Agent, store: string, env: NodeJS.ProcessEnv): void {
  let directory = false;
  try {
    directory = statSync(agent.root).isDirectory();
  } catch {}
  if (!directory) throw new Error(`source-first: missing checkout for live task ${agent.task}`);
  projects.checkout(agent.root, agent.task, store, env, false);
  const current = agents(tmux, store, env).filter((other) => other.window === agent.window);
  if (
    current.length !== 1 ||
    JSON.stringify(current[0].identity) !== JSON.stringify(agent.identity) ||
    ["ambiguous", "missing"].includes(current[0].state)
  )
    throw new Error("source-first: task or Pi pane changed; reopen the picker");
}
export function switchAgent(tmux: string[], agent: Agent, client: string, env: NodeJS.ProcessEnv): void {
  if (!/^[a-zA-Z0-9/_.-]+$(?![\s\S])/.test(client)) throw new Error("source-first: unsupported tmux client name");
  // Only generated IDs and validated metadata may enter a tmux format/command.
  if (
    !/^\$[0-9]+$(?![\s\S])/.test(agent.session) ||
    !/^@[0-9]+$(?![\s\S])/.test(agent.window) ||
    !/^%[0-9]+$(?![\s\S])/.test(agent.pane) ||
    !/^[0-9]+$(?![\s\S])/.test(agent.pid) ||
    !/^[01]$(?![\s\S])/.test(agent.dead) ||
    !/^[a-zA-Z0-9_-]+$(?![\s\S])/.test(agent.project) ||
    !/^[a-z][a-z0-9_-]{0,31}$(?![\s\S])/.test(agent.task)
  )
    throw new Error("source-first: task or Pi pane changed; reopen the picker");
  const expected = new Map([
    ["session_id", agent.session],
    ["window_id", agent.window],
    ["pane_id", agent.pane],
    ["pane_pid", agent.pid],
    ["pane_dead", agent.dead],
    ["@sf-role", "PI"],
    ["@sf-project", agent.project],
    ["@sf-task", agent.task],
  ]);
  if (validContext(agent.context, agent.pid)) expected.set("@sf-context", agent.context);
  let condition = "1";
  for (const [field, value] of expected)
    condition = "#{&&:" + condition + ",#{==:#{" + field + "}," + value + "}}";
  const result = subprocess.spawnSync(
    tmux[0],
    [
      ...tmux.slice(1),
      "-N",
      "if-shell",
      "-F",
      "-t",
      `${agent.target}.${agent.pane}`,
      condition,
      `switch-client -c '${client}' -t '${agent.target}'`,
      "display-message -p stale",
    ],
    { env, encoding: "utf8" },
  );
  if (result.error || result.status !== 0 || result.stdout)
    throw new Error("source-first: task or Pi pane changed; reopen the picker");
}
export { switchAgent as switch };
