/** Which windows, panes and Pi tabs a project had open. Neovim and Pi keep their own contents beside it. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { execute, isDir, lines, output, state, type Env } from "./system.ts";

export type Tab = { id: string; name: string; shown: boolean };
export type Pane = { role: "SOURCE" | "PI" | ""; run: "" | "lazygit"; cwd: string; active: boolean };
export type Layout = { layout: string; panes: Pane[]; tabs: Tab[] };
export type Window = { task: string; name: string; active: boolean; plain?: Layout };
type Project = { version: 1; root: string; windows: Window[] };

const folder = join(state, "restore");
export const place = (project: string, task: string) => join(folder, project + "." + task);
const pairId = /^[0-9a-f]{32}$/;
const taskName = /^[a-z][a-z0-9_-]{0,31}$/;
const conversation = /^[a-zA-Z0-9]([a-zA-Z0-9_-]{0,126}[a-zA-Z0-9])?$/;
const shape = /^[0-9a-f]{4},[0-9x,[\]{}]{1,4000}$/;
// tmux reads a ; at the end of an argument as the end of the command.
const text = (value: unknown) => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, "").replace(/;+$/, "") : "");

function read(path: string): any {
  try {
    const found = JSON.parse(readFileSync(path, "utf8"));
    return found?.version === 1 ? found : undefined;
  } catch {
    return;
  }
}
function write(path: string, value: object) {
  const next = JSON.stringify(value);
  if (JSON.stringify(read(path)) === next) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path + ".new", next, { mode: 0o600 });
  renameSync(path + ".new", path);
}

// These files are private, but a later version or a hand edit can still surprise us. Nothing in them is
// run: a pane is a shell, Lazygit or the task's own programs.
function layout(found: any): Layout | undefined {
  if (!found || !Array.isArray(found.panes) || !Array.isArray(found.tabs)) return;
  return {
    layout: shape.test(found.layout) ? found.layout : "",
    panes: found.panes.slice(0, 32).map((p: any) => ({
      role: p?.role === "SOURCE" || p?.role === "PI" ? p.role : "",
      run: p?.run === "lazygit" ? "lazygit" : "",
      cwd: typeof p?.cwd === "string" && isAbsolute(p.cwd) ? p.cwd : "",
      active: p?.active === true,
    })),
    tabs: found.tabs
      .filter((t: any) => conversation.test(t?.id))
      .slice(0, 16)
      .map((t: any) => ({ id: t.id, name: text(t.name).slice(0, 80), shown: t.shown === true })),
  };
}
export function task(project: string, name: string) {
  return layout(read(join(place(project, name), "window.json")));
}
export function project(name: string, root: string): Window[] {
  const found = read(join(folder, name + ".json"));
  if (!found || found.root !== root || !Array.isArray(found.windows)) return [];
  const seen = new Set<string>();
  return found.windows.slice(0, 64).flatMap((w: any): Window[] => {
    const own = typeof w?.task === "string" && taskName.test(w.task) ? w.task : "";
    if (own && seen.has(own)) return [];
    seen.add(own);
    const plain = own ? undefined : layout(w?.plain);
    return own || plain ? [{ task: own, name: text(w.name) || "Shell", active: w.active === true, plain }] : [];
  });
}

const fields = [
  "session_name", "window_id", "window_name", "window_active", "window_layout", "pane_active", "pane_current_command",
  "pane_current_path", "@sf-project", "@sf-task", "@sf-pair", "@sf-root", "@sf-role", "@sf-tab-name", "@sf-tab-conversation",
] as const;
type Row = Record<(typeof fields)[number], string>;

/** Note what is open now. A closed project keeps what was noted last. */
export function remember(tmux: string[], env: Env, sessions: Iterable<string>) {
  const fmt = fields.map((field) => "#{" + field + "}").join("\t");
  const rows = lines(output([...tmux, "-N", "list-panes", "-a", "-F", fmt], env)).flatMap((line): Row[] => {
    const values = line.split("\t");
    return values.length === fields.length ? [Object.fromEntries(fields.map((f, i) => [f, values[i]])) as Row] : [];
  });
  const tab = (row: Row, shown: boolean): Tab[] =>
    conversation.test(row["@sf-tab-conversation"])
      ? [{ id: row["@sf-tab-conversation"], name: Buffer.from(row["@sf-tab-name"], "base64url").toString("utf8"), shown }]
      : [];
  for (const name of sessions) {
    const own = rows.filter((row) => row.session_name === name);
    if (!own.length) continue;
    const windows: Window[] = [];
    for (const id of new Set(own.map((row) => row.window_id))) {
      const panes = own.filter((row) => row.window_id === id),
        [first] = panes;
      const owned = first["@sf-project"] === name && taskName.test(first["@sf-task"]) ? first["@sf-task"] : "";
      const pi = panes.find((row) => row["@sf-role"] === "PI");
      let tabs = pi ? tab(pi, true) : [];
      // A Pi that is starting or was closed has not said which conversations it holds.
      if (owned && !tabs.length) tabs = task(name, owned)?.tabs ?? [];
      else if (pairId.test(first["@sf-pair"]))
        tabs.push(...rows.filter((row) => row.session_name === "__sf_tabs_" + first["@sf-pair"]).flatMap((row) => tab(row, false)));
      const now: Layout = {
        layout: first.window_layout,
        panes: panes.map((row) => ({
          role: row["@sf-role"] === "SOURCE" || row["@sf-role"] === "PI" ? row["@sf-role"] : "",
          run: row.pane_current_command === "lazygit" ? "lazygit" : "",
          cwd: row.pane_current_path,
          active: row.pane_active === "1",
        })),
        tabs,
      };
      if (owned) write(join(place(name, owned), "window.json"), { version: 1, ...now });
      windows.push({
        task: owned, name: first.window_name, active: first.window_active === "1", ...(owned ? {} : { plain: now }),
      });
    }
    const root = own.find((row) => row["@sf-root"])?.["@sf-root"];
    if (root) write(join(folder, name + ".json"), { version: 1, root, windows } satisfies Project);
  }
}

const shell = (dir: string, fallback: string) => ["-c", (isDir(dir) && !dir.endsWith(";") ? dir : fallback).replaceAll("#", "##")];
const ends = (run: string) => ["set-option", "-p", "remain-on-exit", run ? "failed" : "off"];

/** Add the other panes of a window and give all of them their old places. */
export function arrange(tmux: string[], env: Env, target: string, saved: Layout, cwd: string) {
  const roles = lines(output([...tmux, "list-panes", "-t", target, "-F", "#{pane_id} #{@sf-role}"], env)).map((row) => row.split(" "));
  const wanted: string[] = [];
  for (const pane of saved.panes) {
    const at = roles.findIndex(([, role]) => role === pane.role);
    if (at !== -1) wanted.push(...roles.splice(at, 1)[0].slice(0, 1));
    else if (pane.role) return; // not a window we know how to draw
    else {
      wanted.push(
        output(
          [...tmux, "split-window", "-d", "-P", "-F", "#{pane_id}", "-t", target, ...shell(pane.cwd, cwd), ...(pane.run ? [pane.run] : [])],
          env,
        ),
      );
      output([...tmux, ...ends(pane.run).toSpliced(2, 0, "-t", wanted.at(-1)!), ";", "select-layout", "-t", target, "tiled"], env);
    }
  }
  // One of the two programs was closed. It is open again now, so its old layout has no room for it.
  const order = lines(output([...tmux, "list-panes", "-t", target, "-F", "#{pane_id}"], env));
  if (!roles.length && saved.layout) {
    for (const [i, id] of wanted.entries()) {
      if (order[i] === id) continue;
      output([...tmux, "swap-pane", "-d", "-s", id, "-t", order[i]], env);
      order[order.indexOf(id)] = order[i];
      order[i] = id;
    }
    execute([...tmux, "select-layout", "-t", target, saved.layout], env);
  } else if (wanted.length > 2 || roles.length) execute([...tmux, "select-layout", "-t", target, "main-vertical"], env);
  const active = wanted[saved.panes.findIndex((pane) => pane.active)];
  if (active) output([...tmux, "select-pane", "-t", active], env);
}

/** A window that belongs to no task: a shell, Lazygit, or a command that is not run again. */
export function plain(tmux: string[], env: Env, sid: string, saved: Window, cwd: string) {
  const [first] = saved.plain!.panes;
  const [target, pane] = output(
    [
      ...tmux, "new-window", "-d", "-P", "-F", "#{session_id}:#{window_id} #{pane_id}", "-t", sid + ":", "-n", saved.name,
      ...shell(first?.cwd ?? "", cwd), ...(first?.run ? [first.run] : []),
    ],
    env,
  ).split(" ");
  output([...tmux, "set-option", "-w", "-t", target, "@sf-plain", "1", ";", ...ends(first?.run ?? "").toSpliced(2, 0, "-t", pane)], env);
  if (saved.plain!.panes.length > 1) arrange(tmux, env, target, saved.plain!, cwd);
  return target;
}
