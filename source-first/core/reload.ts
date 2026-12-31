/** Load the current version of everything in one task window, and show the same things again. */
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { descendants } from "./closing.ts";
import { withLock } from "./lock.ts";
import * as pi from "./pi-profile.ts";
import { canonical, execute, lines, output, profile, type Env } from "./system.ts";
import { conversation, editor, launchLock, saved, taskWindow, type Tools } from "./workspace.ts";

const fields = [
  "pid", "session_id", "window_id", "pane_id", "pane_pid", "pane_dead", "@sf-role", "@sf-pid", "@sf-state", "@sf-children", "@sf-shell", "@sf-keeps", "@sf-server",
  "@sf-pair", "@sf-tabs-home", "@sf-tab-owner", "@sf-tab-name", "@sf-tab-conversation", "@sf-tab-file", "@sf-tab-draft", "@sf-tab-staged",
] as const;
type Pane = Record<(typeof fields)[number], string>;
type Task = ReturnType<typeof taskWindow>;
const decode = (value: string) => Buffer.from(value, "base64url").toString("utf8");
const quote = (args: string[]) => args.map((arg) => `"${arg.replace(/[\\"$]/g, "\\$&")}"`).join(" ");
const identity = ["pid", "session_id", "window_id", "pane_id", "pane_pid", "pane_dead", "@sf-role", "@sf-pair", "@sf-tabs-home"] as const;
const same = (pane: Pane, names: (typeof fields)[number][] = []) =>
  [...identity, ...names].reduce((rest, name) => `#{&&:#{==:#{${name}},${pane[name]}},${rest}}`, "1");
// The old program still writes what it keeps after its pane is gone. Start only when it has finished.
const after = (pid: string, command: string[]) => [
  "/bin/sh", "-c",
  'i=0; while kill -0 "$0" 2>/dev/null; do if [ $i -ge 100 ]; then echo "Previous process did not exit; reload stopped." >&2; exit 1; fi; sleep .05; i=$((i+1)); done; exec "$@"',
  pid, ...command,
];

function panes(tmux: string[], env: Env, ...target: string[]) {
  const result = execute([...tmux, "-N", "list-panes", ...target, "-F", fields.map((f) => "#{" + f + "}").join("\t")], env);
  return lines(result.stdout.replace(/\n$/, "")).flatMap((line): Pane[] => {
    const values = line.split("\t");
    // These go back into a tmux command, so only plain words may.
    const plain = values.every((value, i) => fields[i] === "@sf-server" || /^[%$@?:a-zA-Z0-9_-]*$/.test(value));
    return values.length === fields.length && plain ? [Object.fromEntries(fields.map((f, i) => [f, values[i]])) as Pane] : [];
  });
}

/** Replace the program only if the pane is still the one that was looked at. */
function respawn(tmux: string[], env: Env, pane: Pane, checks: string, path: string, command: string[], before: string[][] = []) {
  const run = ["respawn-pane", "-k", "-t", pane.pane_id, "-c", path.replaceAll("#", "##"), "-e", "PATH=" + env.PATH, ...command];
  return !output(
    [...tmux, "-N", "if-shell", "-F", "-t", pane.pane_id, checks, [...before, run].map(quote).join(" ; "), "display-message -p changed"], env,
  );
}

function reloadEditor(tmux: string[], tools: Tools, env: Env, task: Task, pane: Pane | undefined): string | undefined {
  if (!pane) return "Neovim is closed";
  let wait = pane.pane_pid;
  if (pane.pane_dead === "0") {
    if (!pane["@sf-keeps"] || !pane["@sf-server"]) return "this Neovim is too old to keep its files: save, :qa, then reload again";
    let answer;
    try {
      const ask = `luaeval("type(_G.SourceFirstReload) == 'function' and SourceFirstReload() or 'old'")`;
      answer = execute([tools.nvim, "--server", pane["@sf-server"], "--remote-expr", ask], env, 3000);
    } catch { return "Neovim did not answer"; }
    const [said, pid] = (answer.stdout || answer.stderr).trim().split(" ");
    if (said === "old") return "save your files, use :qa, then reload again to update this Neovim";
    if (said === "busy") return "Neovim runs a check or a terminal";
    if (said === "unsaved") return "Neovim has edits that cannot be restored: save them before reloading";
    if (said !== "kept" || !/^\d+$/.test(pid ?? "")) return "Neovim could not store its files";
    wait = pid;
  }
  const command = editor(tools, task.name, task.task, task.pair);
  const started = respawn(tmux, env, pane, same(pane), task.path, pane.pane_dead === "1" ? command : after(wait, command));
  return started ? undefined : "Neovim changed meanwhile";
}

/** A reason to leave this Pi alone, or to try again once it is idle. */
function reloadPi(tmux: string[], tools: Tools, env: Env, task: Task, home: string, pane: Pane): { wait?: string; skip?: string } {
  const parked = pane["@sf-role"] === "PI-PARKED";
  const [pair, owner, id, extra] = pane["@sf-tab-owner"].split(":");
  const chat = pane["@sf-tab-conversation"], file = decode(pane["@sf-tab-file"]);
  if (parked && pane["@sf-tabs-home"] !== home) return { skip: "a parked Pi does not belong to this task" };
  if (pane.pane_dead === "0" && pane["@sf-pid"] !== pane.pane_pid) return { wait: "Pi has not reported its state" };
  if (pair !== task.pair || owner !== pane.pane_pid || !/^[0-9a-f]{32}$/.test(id ?? "") || extra !== undefined ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(chat)) return { skip: "a Pi here is not linked to its task" };
  if (!file) return { skip: "a Pi here has no saved conversation location" };
  if (canonical(dirname(file)) !== canonical(saved(task.name, task.task))) return { skip: "a Pi here shows a conversation from elsewhere" };
  if (pane.pane_dead === "0") {
    if (pane["@sf-state"] === "waiting") return { wait: "Pi needs your answer" };
    if (!["idle", "done", "stopped", "error"].includes(pane["@sf-state"]) || Number(pane["@sf-children"]) > 0)
      return { wait: "Pi is working" };
    // Your own ! command. An MCP server also runs under Pi, always, and looks the same from outside.
    if (pane["@sf-shell"] === "1") return { wait: "Pi is working" };
    if (!pane["@sf-shell"] && descendants([pane.pane_pid]).length > 1)
      return { skip: "this Pi is too old to say what runs in it: exit it with Ctrl-D, then Ctrl-S r" };
    if (!pane["@sf-keeps"] && (pane["@sf-tab-draft"] === "1" || Number(pane["@sf-tab-staged"]) > 0))
      return { skip: "this Pi is too old to keep its draft: send or clear it, then reload again" };
  }
  const name = decode(pane["@sf-tab-name"]).replace(/[\x00-\x1f\x7f]|;+$/g, "");
  const command = [
    ...conversation(tools, task.name, task.task, task.pair, [
      "SOURCE_FIRST_TAB_HOME=" + home, "SOURCE_FIRST_TAB_ID=" + id, "SOURCE_FIRST_TAB_NAME=" + name,
    ]),
    "--session-id", chat,
  ];
  // A parked Pi starts as a new one there does: unclaimed, in a window named after its tab.
  const before = parked
    ? [
        ["set-option", "-pu", "-t", pane.pane_id, "@sf-tab-owner"], ["set-option", "-pu", "-t", pane.pane_id, "@sf-role"],
        ["rename-window", "-t", pane.pane_id, "tab-" + id],
      ]
    : [];
  const checks = same(pane, ["@sf-pid", "@sf-state", "@sf-children", "@sf-shell", "@sf-keeps", "@sf-tab-owner", "@sf-tab-conversation",
    "@sf-tab-name", "@sf-tab-draft", "@sf-tab-staged"]);
  return respawn(tmux, env, pane, checks, task.path, pane.pane_dead === "1" ? command : after(pane.pane_pid, command), before)
    ? {} : { wait: "Pi changed meanwhile" };
}

export async function reload(tmux: string[], tools: Tools, window: string, env: Env) {
  const option = (...args: string[]) => execute([...tmux, "-N", "set-option", ...args], env);
  const say = (message: string) => {
    const clients = execute([...tmux, "-N", "list-clients", "-F", "#{window_id}\t#{client_name}"], env);
    for (const row of lines(clients.stdout.trimEnd())) {
      const [at, client] = row.split("\t");
      if (at === window) execute([...tmux, "-N", "display-message", "-d", "6000", "-c", client, message.replaceAll("#", "##")], env);
    }
  };
  const list = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");
  const token = randomBytes(8).toString("hex");
  let claimed = false;
  const ours = () => execute([...tmux, "-N", "display-message", "-p", "-t", window, "#{@sf-reload}"], env).stdout.trim() === token;
  try {
    if (pi.outdated()) pi.install();
    const config = join(profile, "tmux.conf");
    if (output([...tmux, "-N", "show-options", "-gqv", "@source-first-profile"], env) !== "1")
      throw new Error("This is not the Source First server");
    output([...tmux, "-N", "source-file", "-n", config], env);
    output([...tmux, "-N", "source-file", config], env);
    const done = ["tmux"], left = new Set<string>(), notes = new Set<string>();
    if (!output([...tmux, "-N", "display-message", "-p", "-t", window, "#{@sf-task}"], env))
      return say("Reloaded tmux. Neovim and Pi reload from their own task window.");
    const all = (task: Task) => [
      ...panes(tmux, env, "-t", window).filter((p) => p["@sf-role"] === "PI"),
      ...panes(tmux, env, "-s", "-t", "=__sf_tabs_" + task.pair + ":").filter((p) => p["@sf-role"] === "PI-PARKED"),
    ];
    const look = () => taskWindow(tmux, window, env);
    const attempt = () => {
      const waits = new Set<string>();
      const active = withLock(launchLock, () => {
        if (!ours()) return false;
        const task = look();
        for (const pane of all(task).filter((p) => left.has(p.pane_id))) {
          const { wait, skip } = reloadPi(tmux, tools, env, task, task.first.session_id + ":" + window, pane);
          if (wait) waits.add(wait);
          else left.delete(pane.pane_id);
          if (skip) notes.add(skip);
          else if (!wait && !done.includes("Pi")) done.push("Pi");
        }
        return true;
      });
      return active ? [...waits] : undefined;
    };
    withLock(launchLock, () => {
      const task = look();
      claimed = option("-w", "-t", window, "@sf-reload", token).status === 0; // a newer request takes over
      if (!claimed) throw new Error("The task window changed");
      const problem = reloadEditor(tmux, tools, env, task, panes(tmux, env, "-t", window).find((p) => p["@sf-role"] === "SOURCE"));
      if (problem) notes.add(problem);
      else done.push("Neovim");
      for (const pane of all(task)) left.add(pane.pane_id);
    });
    let waits = attempt();
    if (!waits) return;
    const told = [...notes].map((note) => " " + note[0].toUpperCase() + note.slice(1) + ".").join("");
    say(`Reloaded ${list(done)}.${told}` + (waits.length ? ` ${waits[0]}, so it reloads when it is done.` : ""));
    if (!waits.length) return;
    notes.clear();

    const end = Date.now() + 2 * 60 * 60 * 1000;
    while (waits.length && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      waits = attempt();
      if (!waits) return; // closed, or reloaded again
    }
    say(waits.length ? "Pi was busy for two hours, so it was not reloaded." : `Finished reloading this window.${[...notes].map((n) => " " + n[0].toUpperCase() + n.slice(1) + ".").join("")}`);
  } catch (error) {
    say("Reload stopped: " + (error instanceof Error ? error.message.replace(/^source-first: /, "") : String(error)));
  } finally {
    if (claimed) withLock(launchLock, () => { if (ours()) option("-wu", "-t", window, "@sf-reload"); });
  }
}
