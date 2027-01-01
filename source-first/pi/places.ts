/** Files the recent conversation points at, opened in the paired Neovim on request. */
import { execFile, execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { binding, clean, type View } from "./modal.ts";

export type Place = { path: string; line?: number; text: string };
const LIMIT = 40;
// `path with spaces.ts`:12, src/a.ts:12, src/a.ts#L12, app/(group)/[id]/page.tsx
const TOKEN = /`([^`\n]{1,300})`(?::(\d+))?|([\w@.+~$()[\]\/-]{2,300})(?::(\d+)|#L(\d+))?/g;

function finder(cwd: string) {
  const root = realpathSync(cwd);
  const known = new Map<string, string | undefined>();
  let names: Map<string, string[]> | undefined;

  function file(name: string) {
    try {
      const real = realpathSync(resolve(root, name));
      const path = relative(root, real);
      if (!real.startsWith(root + sep) || path.split(sep)[0] === ".git" || !statSync(real).isFile()) return;
      return path;
    } catch { return; }
  }
  // "charges.ts:34" is common in prose. Accept it only if one file has that ending.
  function unique(name: string) {
    if (!names) {
      names = new Map();
      try {
        const list = execFileSync("git", ["-C", root, "ls-files", "-coz", "--exclude-standard"],
          { encoding: "utf8", timeout: 1500, maxBuffer: 32 << 20, stdio: ["ignore", "pipe", "ignore"] });
        for (const path of list.split("\0")) {
          const key = basename(path);
          if (key) names.set(key, [...(names.get(key) ?? []), path]);
        }
      } catch { /* not a repository, or too large to search */ }
    }
    const found = (names.get(basename(name)) ?? []).filter(path => path === name || path.endsWith("/" + name));
    return found.length === 1 ? file(found[0]) : undefined;
  }
  return (name: string) => {
    if (!known.has(name)) {
      const bare = name.replace(/^[([]+(?![^([]*[)\]])/, "").replace(/[.,;:]+$/, "");
      const inner = bare.replace(/^\((.*)\)$/, "$1").replace(/^\[(.*)\]$/, "$1").replace(/\)$/, "");
      let path = file(name) ?? file(bare) ?? file(inner);
      if (!path && /^[\w@+-][\w@.+/-]*\.\w+$/.test(inner)) path = unique(inner);
      known.set(name, path);
    }
    return known.get(name);
  };
}

/** The file named at a character of a line, or the next one after it. */
export function named(ctx: ExtensionContext, text: string, at: number): Place | undefined {
  const find = finder(ctx.cwd);
  for (const m of text.matchAll(TOKEN)) {
    const name = m[1] ?? m[3];
    const path = m.index + m[0].length > at && /[./]/.test(name) && find(name);
    if (path) return { path, line: Number(m[2] ?? m[4] ?? m[5]) || undefined, text: "" };
  }
}

export function mentioned(ctx: ExtensionContext): Place[] {
  const find = finder(ctx.cwd);
  const places: Place[] = [];
  const add = (name: string, line: string | undefined, text: string) => {
    const path = find(name);
    if (!path || places.length >= LIMIT) return !!path;
    const at = line ? Math.min(Number(line), 9_999_999) || undefined : undefined;
    const same = places.find(p => p.path === path && (p.line === at || !at));
    if (!same) places.push({ path, line: at, text });
    return true;
  };
  function scan(body: string) {
    for (const row of body.slice(0, 65536).split("\n")) {
      const plain = (s: string) => clean(s).replace(/^[-*#>\s]+|[*`]/g, "");
      for (const m of row.matchAll(TOKEN)) {
        // What is said about the place, not the path again.
        const said = plain(row.slice(m.index + m[0].length)).replace(/^[\s:,;.)\]–—-]+/, "");
        const text = (said.length > 2 ? said : plain(row.slice(0, m.index))).slice(0, 160);
        // Also "`a.ts` line 12" and "`a.ts` (lines 12–20)".
        const after = row.slice(m.index + m[0].length).match(/^\s?\(?lines?\s(\d+)/i)?.[1];
        if (m[1] !== undefined) {
          const inside = m[1].match(/^(.*?)(?::(\d+)(?:[-–:].*)?|#L(\d+).*)?$/)!;
          if (add(inside[1], inside[2] ?? inside[3] ?? m[2] ?? after, text)) continue;
          for (const n of m[1].matchAll(TOKEN)) if (n[3] && /[./]/.test(n[3])) add(n[3], n[4] ?? n[5], text);
        } else if (/[./]/.test(m[3])) add(m[3], m[4] ?? m[5] ?? after, text);
      }
    }
  }
  const words = (content: unknown) => typeof content === "string" ? content
    : Array.isArray(content) ? content.map(c => c?.type === "text" ? c.text : "").join("\n") : "";

  // Newest first, back through the last three exchanges.
  let turns = 0;
  for (const entry of ctx.sessionManager.getBranch().reverse()) {
    if (places.length >= LIMIT || turns >= 3) break;
    if (entry.type === "custom_message") scan(words(entry.content));
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") turns++;
    else if (message.role === "assistant") {
      scan(words(message.content));
      for (const part of message.content) {
        const path = part.type === "toolCall" && /^(edit|write)$/.test(part.name) ? part.arguments?.path : undefined;
        if (typeof path === "string") add(path, undefined, part.type === "toolCall" ? part.name + " by Pi" : "");
        // The facts of a planning question are not in its reply.
        const asked = part.type === "toolCall" && part.name === "plan_ask" ? part.arguments?.questions : undefined;
        if (Array.isArray(asked)) for (const fact of asked.flatMap(q => Array.isArray(q?.facts) ? q.facts : [])) {
          const [, file, line] = /^([^:]+):(\d+)/.exec(typeof fact?.at === "string" ? fact.at : "") ?? [];
          if (file) add(file, line, typeof fact.says === "string" ? clean(fact.says).slice(0, 160) : "");
        }
      }
    } else if (message.role === "toolResult" && message.toolName.startsWith("subagent")) scan(words(message.content));
  }
  return places;
}

/** Call into the Neovim of this exact window, found by its role, and go there once it says ok. The called function
    checks the pair itself. */
export function visit(call: (pair: string) => string, done: (problem?: string) => void) {
  const { SOURCE_FIRST_PAIR: pair, TMUX_PANE: pane } = process.env;
  if (!pair || !/^[0-9a-f]{32}$/.test(pair) || !pane || !/^%\d+$/.test(pane)) return done("no paired editor");
  const fmt = "#{pane_id}|#{@sf-role}|#{pane_dead}|#{@sf-server}";
  execFile("tmux", ["list-panes", "-t", pane, "-F", fmt], { encoding: "utf8", timeout: 1000 }, (error, out) => {
    const editors = (out ?? "").trimEnd().split("\n").map(row => row.split("|")).filter(p => p[1] === "SOURCE" && p[2] === "0");
    if (error || editors.length !== 1) return done("no paired editor here; Ctrl-S | then e opens it");
    const [id, , , server] = editors[0];
    if (!server?.startsWith("/")) return done("restart it with :qa, then Ctrl-S r, to open files from Pi");
    execFile("nvim", ["--server", server, "--remote-expr", call(pair)],
      { encoding: "utf8", timeout: 3000 }, (problem, answer, stderr) => {
        const said = (answer || stderr || "").trim();
        if (/SourceFirst\w+' \(a nil value\)/.test(said)) return done("it runs an older version; :qa, then Ctrl-S r");
        if (problem || said !== "ok") return done(said && !problem ? said : "not answering; check it for a prompt");
        done();
        // Follow only if the reader is still here.
        const here = "#{&&:#{window_active},#{pane_active}}";
        execFile("tmux", ["if-shell", "-F", "-t", pane, here, "select-pane -t " + id], { timeout: 1000 }, () => {});
      });
  });
}

export function show(place: Place, done: (problem?: string) => void) {
  const body = Buffer.from(JSON.stringify({ path: place.path, line: place.line })).toString("base64");
  visit(pair => `v:lua.SourceFirstOpen('${pair}', '${body}')`, done);
}

export class Places {
  open = false;
  private rows: Place[] = [];
  private selected = 0;
  private busy = false;
  private problem?: string;

  constructor(private ctx: ExtensionContext, private redraw: () => void) {}

  input(data: string) {
    if (!this.open) {
      if (!matchesKey(data, "f9")) return false;
      this.problem = undefined;
      this.rows = mentioned(this.ctx);
      this.selected = 0;
      this.open = true;
    } else if (matchesKey(data, "f9") || matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "q") {
      this.open = false;
    } else if (matchesKey(data, "enter")) {
      const place = this.rows[this.selected];
      if (place) this.show(place);
    } else {
      const step = data === "j" || matchesKey(data, "down") ? 1 : data === "k" || matchesKey(data, "up") ? -1 : 0;
      this.selected = Math.max(0, Math.min(this.rows.length - 1, this.selected + step));
    }
    this.redraw();
    return true;
  }

  private show(place: Place) {
    if (this.busy) return;
    this.busy = true;
    this.problem = undefined;
    const list = this.rows;
    show(place, problem => {
      this.busy = false;
      // A notification in the transcript can be under this very popup.
      // Never close a new list or attach an old failure to it.
      const message = problem && "Neovim: " + clean(problem).slice(0, 160);
      if (!this.open || list !== this.rows) {
        if (message) this.ctx.ui.notify(message, "warning");
        return;
      }
      if (message) {
        this.problem = message;
        this.redraw();
        return;
      }
      this.open = false;
      this.redraw();
    });
  }

  view(): View {
    const fg = this.ctx.ui.theme.fg.bind(this.ctx.ui.theme);
    return {
      title: "Code mentioned", about: this.rows.length + (this.rows.length === 1 ? " place" : " places"),
      head: this.problem ? [fg("warning", this.problem)] : undefined,
      rows: this.rows.map(place => ({ path: true, title: place.path + (place.line ? ":" + place.line : ""), detail: place.text })),
      empty: "No files from this checkout in the latest replies.",
      selected: this.selected,
      pick: index => { this.selected = index; this.input("\r"); },
      hint: fg("muted", "Your draft stays here"), keys: [binding(this.ctx.ui.theme, "↑ ↓ move"), binding(this.ctx.ui.theme, "Enter open in Neovim")],
    };
  }
}
