/** One explicit request from this Neovim to the verified lead in this exact task. */
import { lstatSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { isAbsolute, relative } from "node:path";
import type { ContextReply, ContextRequest, EditorRequest } from "../pi/protocol.ts";
import { exits } from "./log-codes.ts";
import { version } from "./pi-profile.ts";
import { checkout, identity } from "./projects.ts";
import { canonical, isFile, lines, output, socket, within, worktrees } from "./system.ts";

const fields = [
  "session_name",
  "window_id",
  "@sf-project",
  "@sf-task",
  "@sf-root",
  "pane_id",
  "pane_pid",
  "pane_dead",
  "@sf-role",
  "@sf-context",
  "@sf-adapter",
] as const;
const reads = new Set(["inspect", "places", "engine"]);
const settings = new Set(["model", "effort", "hold", "release"]);
// The endpoint that listed the choices. Checked here, so Pi panes with an older adapter are covered too.
type Request = EditorRequest & { endpoint?: string };

// Neovim logs the exit code, not the message. Old editors only see that it failed.
type Outcome = keyof typeof exits;
class Failure extends Error {
  exitCode: number;
  constructor(outcome: Outcome, message = outcome as string) {
    super(message);
    this.exitCode = exits[outcome];
  }
}
class Refusal extends Failure {}
function requireThat(ok: unknown, reason: string, outcome: Outcome = "bridge.unpaired"): asserts ok {
  if (!ok) throw new Refusal(outcome, reason);
}
function tmux(...args: string[]) {
  try {
    return output(["tmux", "-N", "-S", socket, ...args], process.env, 1000);
  } catch {
    throw new Failure("bridge.tmux_failed");
  }
}

function panes(source: string, request: EditorRequest) {
  const fmt = fields.map((field) => "#{" + field + "}").join("\t");
  const records = lines(tmux("list-panes", "-t", source, "-F", fmt)).map((row) => {
    const values = row.split("\t");
    requireThat(values.length === fields.length, "missing or ambiguous Source First pair");
    return Object.fromEntries(fields.map((field, index) => [field, values[index]]));
  });
  const editors = records.filter((p) => p["@sf-role"] === "SOURCE");
  const leads = records.filter((p) => p["@sf-role"] === "PI");
  if (editors.length === 1 && !leads.length)
    throw new Refusal("bridge.unpaired", "conversation pane is closed; Ctrl-S | then p reopens it");
  requireThat(editors.length === 1 && leads.length === 1, "missing or ambiguous Source First pair");
  const [editor] = editors,
    [lead] = leads;
  // Neovim can run an embedded editor core under the native TUI.
  requireThat(
    editor.pane_id === source &&
      process.ppid === request.pid &&
      [request.pid, request.parent].includes(Number(editor.pane_pid)) &&
      editor.pane_dead === "0" &&
      lead.pane_dead === "0" &&
      /^%\d+$/.test(lead.pane_id) &&
      /^@\d+$/.test(editor.window_id) &&
      editor.window_id === lead.window_id &&
      /^\d+$/.test(lead.pane_pid),
    "source or lead is no longer live",
  );
  return { editor, lead };
}

// No text on argv, in tmux buffers or in temporary files. Send exactly once:
// a timeout is not proof that Pi didn't receive the request.
function exchange(path: string, request: ContextRequest, timeout: number): Promise<ContextReply> {
  return new Promise((resolve, reject) => {
    const client = createConnection(path);
    const timer = setTimeout(() => client.destroy(new Failure("bridge.timeout")), timeout);
    const chunks: Buffer[] = [];
    let size = 0;
    client.once("connect", () => client.write(JSON.stringify(request) + "\n"));
    client.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) return client.destroy();
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Failure("bridge.bad_reply"));
      }
      client.destroy();
    });
    client.on("error", (error) => reject(error instanceof Failure ? error : new Failure("bridge.unreachable")));
    client.once("close", () => {
      clearTimeout(timer);
      reject(new Failure("bridge.bad_reply"));
    });
  });
}

async function send({ endpoint, ...request }: Request) {
  const { SOURCE_FIRST_PAIR: pair = "", TMUX_PANE: source = "" } = process.env;
  requireThat(
    /^[a-f0-9]{32}$/.test(pair) && /^%\d+$/.test(source),
    "not a paired workspace; open a new Source First task",
  );
  const { editor, lead } = panes(source, request);
  const task = lead["@sf-task"],
    project = lead["@sf-project"],
    target = lead.pane_id;
  requireThat(isAbsolute(lead["@sf-root"]), "missing project metadata");
  const root = realpathSync.native(lead["@sf-root"]);
  requireThat(
    project === lead.session_name && identity(root) === project && /^[a-z][a-z0-9_-]{0,31}$/.test(task),
    "workspace identity changed",
  );
  const token = lead["@sf-context"];
  const suffix = token.split(":")[2];
  requireThat(
    token === pair + ":" + lead.pane_pid + ":" + suffix && /^[a-zA-Z0-9]{6}$/.test(suffix),
    "paired lead unavailable; check the Pi adapter and task",
  );
  const directory = "/tmp/sf-ctx-" + suffix;
  const info = lstatSync(directory, { throwIfNoEntry: false });
  if (!info) throw new Failure("bridge.unreachable");
  requireThat(
    info.isDirectory() && info.uid === process.getuid!() && !(info.mode & 0o077),
    "unsafe context directory",
  );

  const { kind } = request;
  if (kind === "model" || kind === "effort") {
    requireThat(endpoint, "restart Neovim to change model or effort: :qa, then Ctrl-S r", "bridge.stale");
    // Each Pi process and session has its own token. Two tabs can share a task, model and label.
    requireThat(endpoint === token, "conversation changed; nothing applied. Open the list again", "bridge.stale");
  }
  if (kind === "focus") {
    // The client must still be here when tmux executes the command.
    const test = "#{&&:#{window_active},#{&&:#{pane_active},#{==:#{window_id}," + editor.window_id + "}}}";
    requireThat(
      !tmux("if-shell", "-F", "-t", source, test, "select-pane -Z -t " + target, "display-message -p cancelled"),
      "source is no longer active",
      "bridge.refused",
    );
    return "focused " + task;
  }
  const cwd = checkout(root, task, worktrees, process.env, false);
  const control = reads.has(kind) || settings.has(kind);
  // A plan is kept outside the checkout. Its text comes along, and its place is not told.
  if (kind === "plan") delete request.path;
  else if (!control) {
    const path = request.path;
    requireThat(
      path &&
        isAbsolute(path) &&
        !path.split("/").includes("..") &&
        [path, canonical(path)].every((p) => within(cwd, p) && !relative(cwd, p).split("/").includes(".git")),
      "file outside this checkout or in Git metadata",
      "bridge.bad_request",
    );
    requireThat(
      kind === "code" || kind === "patch" || isFile(path),
      "save the file first or attach a code snapshot",
      "bridge.bad_request",
    );
    request.path = relative(cwd, path);
  }
  const reply = await exchange(
    directory + "/lead.sock",
    {
      ...request,
      kind,
      pid: Number(editor.pane_pid),
      cwd,
      project,
      task,
      source,
      target,
      token,
      window: lead.window_id,
    },
    control ? 3500 : 1500,
  );
  if (!reply.ok) {
    // An older Pi rejects what it does not know, in words that do not say so. /reload loads that version again.
    if (reply.message.startsWith("Invalid") && lead["@sf-adapter"] !== version())
      throw new Refusal("bridge.refused", "this Pi runs another version. Ctrl-S R updates it, /reload does not");
    throw new Refusal("bridge.refused", reply.message);
  }
  if (kind === "engine" && "lines" in reply) {
    const choices = reply.lines;
    requireThat(choices && typeof choices === "object" && "models" in choices && Array.isArray(choices.models),
      "model list unavailable; check the paired Pi adapter", "bridge.bad_reply");
    return JSON.stringify({ ...choices, endpoint: token });
  }
  if (reads.has(kind) && "lines" in reply) return JSON.stringify(reply.lines);
  if (!reads.has(kind) && "session" in reply) return reply.message + " · " + task + " · " + reply.session;
  throw new Failure("bridge.bad_reply");
}

export async function main() {
  try {
    const raw = await Bun.stdin.text();
    if (Buffer.byteLength(raw) > 128 * 1024) throw new Error("request too large");
    console.log(await send(JSON.parse(raw)));
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const message = "context link unavailable; check the paired Pi draft before retrying";
    throw Object.assign(new Error(message), { exitCode: error instanceof Failure ? error.exitCode : 1 });
  }
}
