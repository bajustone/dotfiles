/** Files the recent conversation points at, opened in the paired Neovim on request. */
import { execFile, execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

export type Place = { path: string; line?: number; text: string };
const LIMIT = 40;
// `path with spaces.ts`:12, src/a.ts:12, src/a.ts#L12, app/(group)/[id]/page.tsx
const TOKEN = /`([^`\n]{1,300})`(?::(\d+))?|([\w@.+~$()[\]\/-]{2,300})(?::(\d+)|#L(\d+))?/g;

const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").trim();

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
      }
    } else if (message.role === "toolResult" && message.toolName.startsWith("subagent")) scan(words(message.content));
  }
  return places;
}

export class Places {
  open = false;
  private rows: Place[] = [];
  private selected = 0;
  private busy = false;

  constructor(private ctx: ExtensionContext, private redraw: () => void) {}

  input(data: string) {
    if (!this.open) {
      if (!matchesKey(data, "f9")) return false;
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

  // Find the editor by role in this exact window, then let it check the pair.
  private show(place: Place) {
    const { SOURCE_FIRST_PAIR: pair, TMUX_PANE: pane } = process.env;
    const fail = (why: string) => {
      this.busy = false;
      this.ctx.ui.notify("Neovim: " + clean(why).slice(0, 160), "warning");
    };
    if (this.busy) return;
    if (!pair || !/^[0-9a-f]{32}$/.test(pair) || !pane || !/^%\d+$/.test(pane)) return fail("no paired editor");
    this.busy = true;
    const fmt = "#{pane_id}|#{@sf-role}|#{pane_dead}|#{@sf-server}";
    execFile("tmux", ["list-panes", "-t", pane, "-F", fmt], { encoding: "utf8", timeout: 1000 }, (error, out) => {
      const editors = (out ?? "").trimEnd().split("\n").map(row => row.split("|")).filter(p => p[1] === "SOURCE" && p[2] === "0");
      if (error || editors.length !== 1) return fail("no paired editor here; Ctrl-S | then e opens it");
      const [id, , , server] = editors[0];
      if (!server?.startsWith("/")) return fail("restart it with :qa, then Ctrl-S r, to open files from Pi");
      const body = Buffer.from(JSON.stringify({ path: place.path, line: place.line })).toString("base64");
      execFile("nvim", ["--server", server, "--remote-expr", `v:lua.SourceFirstOpen('${pair}', '${body}')`],
        { encoding: "utf8", timeout: 3000 }, (problem, answer, stderr) => {
          const said = (answer || stderr || "").trim();
          if (problem || said !== "ok") return fail(said && !problem ? said : "not answering; check it for a prompt");
          this.busy = false;
          this.open = false;
          this.redraw();
          // Follow only if the reader is still here.
          const here = "#{&&:#{window_active},#{pane_active}}";
          execFile("tmux", ["if-shell", "-F", "-t", pane, here, "select-pane -t " + id], { timeout: 1000 }, () => {});
        });
    });
  }

  render(width: number, height: number) {
    const fg = this.ctx.ui.theme.fg.bind(this.ctx.ui.theme);
    const capacity = Math.max(2, Math.min(12, height - 9));
    const first = Math.max(0, this.selected - capacity + 1);
    const lines = [fg("accent", "Code mentioned" + (this.rows.length ? " · " + this.rows.length : ""))];
    if (!this.rows.length) lines.push(fg("muted", "No files from this checkout in the latest replies."));
    this.rows.slice(first, first + capacity).forEach((place, i) => {
      const name = clean(place.path) + (place.line ? ":" + place.line : "");
      const chosen = first + i === this.selected;
      lines.push((chosen ? fg("accent", "› ") : "  ") + fg(chosen ? "accent" : "border", name) + fg("muted", "  " + place.text));
    });
    lines.push(fg("muted", "Enter open in Neovim · j/k · Esc close"));
    return lines.map(line => truncateToWidth(line, width));
  }
}
