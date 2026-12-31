/** The one pop-up design inside Pi: title strip, body and a footer, drawn over the conversation. */
import { basename } from "node:path";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, type OverlayHandle, sliceByColumn, stripTerminalSequences, truncateToWidth, type TUI, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type Color = Parameters<Theme["fg"]>[0];
// Surfaces of source-first-mocha.json. Pi's theme has no background token for most of them.
export const surfaces = {
  crust: "17;17;27", inset: "21;21;32", mantle: "24;24;37", base: "30;30;46",
  panel: "42;42;63", surface: "49;50;68", selection: "67;56;95", found: "93;79;138",
  added: "35;52;56", removed: "59;40;56", line: "64;53;84", edge: "140;122;181", mauve: "203;166;247", text: "205;214;244",
};
// Nerd Font glyphs, which Ghostty carries itself. The tool's name always follows, so nothing depends on them.
const icons: Array<[RegExp, string]> = [
  [/^read$/, "\uea70"], [/^edit$/, "\uea73"], [/^write$/, "\ueadc"], [/^ls$/, "\uea83"], [/^(grep|find)$/, "\uea6d"],
  [/^(bash|powershell)$/, "\uea85"], [/^subagent/, "\uf0c0"], [/^(select|confirm|question|ask)/, "\ueb32"], [/\//, "\ueb2d"],
];
export const icon = (name: string) => icons.find(([of]) => of.test(name))?.[1] ?? "\uf0ad";

/** The end of a path says more than its start. */
export function tail(path: string, width: number) {
  const size = visibleWidth(path);
  return size <= width ? path : width < 2 ? "…" : "…" + sliceByColumn(path, size - width + 1, width - 1, true);
}

// The theme's quiet boundary color.
export const DIVIDER: Color = "scrollbarTrack";
// Lines on the outer edge of a box's own cells, so its surface reaches them. Ghostty draws
// these itself, whatever the font.
export const EDGES = { top: ["🭽", "▔", "🭾"], side: ["▏", "▕"], bottom: ["🭼", "▁", "🭿"] } as const;

// External text may not move the cursor, color the frame or reorder what is shown.
const CONTROLS = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g;
export const cleanLines = (s: string) => stripTerminalSequences(s).replaceAll("\t", "  ").replace(CONTROLS, " ");
export const clean = (s: string) => cleanLines(s).replace(/\s+/g, " ").trim();

/** One row on a surface. Resets inside the text must not end the background early. */
export function fill(surface: keyof typeof surfaces, text: string, width: number) {
  const on = `\x1b[48;2;${surfaces[surface]}m`;
  return on + truncateToWidth(text, width, "…", true).replace(/\x1b\[(?:0|49)?m/g, reset => reset + on) + "\x1b[49m";
}

/** A solid label marks the component that owns the keys. */
export function badge(theme: Theme, text: string, active = true) {
  const label = " " + clean(text) + " ";
  const ink = active ? "\x1b[38;2;" + surfaces.crust + "m" + label + "\x1b[39m" : theme.fg("muted", label);
  return fill(active ? "mauve" : "surface", theme.bold(ink), visibleWidth(label));
}

export function binding(theme: Theme, hint: string) {
  const split = /^(↑ ↓|j k) /.test(hint) ? 3 : hint.indexOf(" ");
  return split < 0 ? theme.fg("text", hint)
    : theme.fg("text", hint.slice(0, split)) + theme.fg("muted", hint.slice(split));
}

/** The right side keeps its text; the left gives way. */
export function sides(left: string, right: string, width: number) {
  right = truncateToWidth(right, width, "…");
  left = truncateToWidth(left, Math.max(0, width - visibleWidth(right) - (right ? 1 : 0)), "…");
  return left + " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right))) + right;
}

// Pi owns one prompt per process. The visual recipient may be a tab alias;
// the task/pair used by the editor bridge never comes from that alias.
export const recipient: { tab?: () => string | undefined } = {};

/** The launcher and typed Pi keep PROJECT-FINGERPRINT/TASK across conversation changes.
    For older launchers, fall back to the session name, then to the checkout. */
export function route(ctx: ExtensionContext) {
  const named = (process.env.SOURCE_FIRST_LEAD ?? ctx.sessionManager.getSessionName())?.match(/^(.+)-[0-9a-f]{12}\/(?:.*\/)?([^/]+)$/);
  const folder = clean(basename(ctx.cwd)) || "main";
  return { project: named ? clean(named[1]) : folder, lead: "pi:" + (recipient.tab?.() || (named ? clean(named[2]) : folder)) };
}

/** Keep the frame outside the selection, including its solid left marker. */
function panel(theme: Theme, width: number) {
  const inner = Math.max(1, width - 2);
  const edge = (text: string) => `\x1b[38;2;${surfaces.edge}m${text}\x1b[39m`;
  const cap = ([left, line, right]: readonly string[]) =>
    fill("panel", edge(left + line.repeat(inner) + right), width);
  const row = (text: string, pad: number, chosen = false) => {
    const body = chosen ? fill("mauve", "", pad) + fill("selection", text, inner - pad)
      : fill("panel", " ".repeat(pad) + text, inner);
    return fill("panel", edge(EDGES.side[0]) + body + edge(EDGES.side[1]), width);
  };
  return { inner, row, top: cap(EDGES.top), bottom: cap(EDGES.bottom) };
}

/** Draw only simple extension questions. Pi still owns the selection, keymap
 * and answer. Its own renderer handles timers, descriptions and long lists. */
export function question(selector: {
  baseTitle: string; options: string[]; selectedIndex: number; countdown?: unknown; children: unknown[];
}, width: number, ctx: ExtensionContext) {
  const { baseTitle, options, selectedIndex } = selector;
  if (width < 32 || selector.countdown || selector.children.length !== 9 ||
      typeof baseTitle !== "string" || !Array.isArray(options) || options.length > 10 || !options[selectedIndex]) return;
  const { theme } = ctx.ui;
  const fg = theme.fg.bind(theme);
  const frame = panel(theme, width);
  const { inner } = frame;
  const row = (text = "", chosen = false) => frame.row(" " + text, 2, chosen);
  const title = wrapTextWithAnsi(cleanLines(baseTitle), inner - 6);
  const lines = [frame.top, ...title.map((line, i) => row(i ? "  " + fg("muted", line)
    : fg("warning", "? ") + theme.bold(fg("text", line)))), row()];
  options.forEach((option, index) => {
    const chosen = index === selectedIndex;
    for (const line of wrapTextWithAnsi(cleanLines(option), inner - 4)) {
      lines.push(row(chosen ? theme.bold(fg("text", line)) : fg("muted", line), chosen));
    }
  });
  lines.push(row());
  for (const line of wrapTextWithAnsi(fg("muted", "Your answer goes to ") + theme.bold(fg("toolTitle", route(ctx).lead)), inner - 4)) {
    lines.push(row(line));
  }
  const kb = getKeybindings();
  const confirm = kb.getKeys("tui.select.confirm")[0];
  const cancel = kb.getKeys("tui.select.cancel")[0];
  if (!confirm || !cancel) return;
  const actions = ["↑ ↓ move", (confirm === "enter" ? "Enter" : confirm) + " answer",
    (cancel === "escape" ? "Esc" : cancel) + " cancel"];
  lines.push(frame.bottom, fill("crust", badge(theme, "CHOOSE") + "  " +
    actions.map(action => binding(theme, action)).join("   "), width));
  if (lines.length + 4 <= (process.stdout.rows || 24)) return lines;
}

export type Row = { title: string; path?: boolean; tool?: string; detail?: string; status?: string; color?: Color };

/** A small file-kind mark keeps completion rows scannable without changing the path text. */
function pathMark(path: string, theme: Theme) {
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? path;
  // Same type roles as Neovim's SourceFirstIcons. The filename never inherits the icon colour.
  if (/[\\/]$/.test(path)) return "\x1b[38;2;116;199;236m\uf07b\x1b[39m  ";
  if (/^\.?tmux\.conf$|\.(?:sh|bash|zsh|bashrc|zshrc)$/i.test(name)) return theme.fg("success", "\uf489  ");
  if (/^Dockerfile(?:\.|$)/i.test(name)) return theme.fg("border", "\uf308  ");
  if (/^readme(?:\.|$)|\.mdx?$/i.test(name)) return theme.fg("toolTitle", "\uf48a  ");
  if (/^\.git|\.(?:html?|rs)$/i.test(name)) return theme.fg("warning", "◆  ");
  if (/\.[mc]?tsx?$/i.test(name)) return theme.fg("border", "\ue628  ");
  if (/\.(?:[mc]?jsx?|py|jsonc?)$/i.test(name)) return theme.fg("syntaxType", "◆  ");
  if (/\.(?:conf|lua)$/i.test(name)) return "\x1b[38;2;180;190;254m◆\x1b[39m  ";
  if (/\.go$/i.test(name)) return "\x1b[38;2;116;199;236m◆\x1b[39m  ";
  return theme.fg(/\.css$/i.test(name) ? "accent" : "dim", "◆  ");
}
export type View = {
  title: string;
  about: string;
  brief?: string; // instead of about, when that does not fit
  hint: string;
  keys: string[]; // the last one stays longest when it is narrow
  leave?: string;
  head?: string[];
  // Either a list to choose from…
  rows?: Row[];
  selected?: number;
  empty?: string;
  query?: { text: string; ghost: string; results?: boolean };
  pick?: (index: number) => void;
  // …or text in a box. The frame keeps the offset inside the text.
  text?: (width: number) => string[];
  scroll?: { offset: number };
  foot?: string;
  // Destructive choices must not be accepted with part of the warning offscreen.
  visibleText?: (all: boolean) => void;
};

/**
 * Draws a view above everything else. It never takes the focus: the editor keeps
 * every key, so an open pop-up cannot replace the draft, its cursor or its undo.
 */
export class Popup {
  private handle?: OverlayHandle;
  private first = 0;
  private completing = false;
  private hits: Array<number | undefined> = [];

  constructor(private tui: TUI, private theme: () => Theme, private view: () => View | undefined,
              private host: { focused: boolean; dock: () => number; press: (key: string) => void }) {}

  // Rows free above the input. Without enough of them, use the whole pane.
  private room() {
    const { rows } = this.tui.terminal;
    const above = rows - this.host.dock();
    return above >= 12 ? { rows: above - 1, below: rows - above + 1 } : { rows, below: 0 };
  }

  // Pi cannot change between its two screen modes while an overlay exists, so this one lives only while open.
  sync() {
    const view = this.host.focused ? this.view() : undefined;
    const open = !!view;
    this.completing = !!view?.query && !view.query.results;
    if (open === !!this.handle) return;
    if (!open) {
      this.handle!.hide();
      this.handle = undefined;
      return;
    }
    const popup = this;
    this.handle = this.tui.showOverlay(this, {
      nonCapturing: true,
      visible: () => popup.host.focused,
      get anchor() { return popup.completing ? "bottom-left" as const : "bottom-center" as const; },
      get width() {
        const { columns } = popup.tui.terminal;
        return Math.min(popup.completing ? 70 : 96, columns >= 56 ? columns - 2 : columns);
      },
      get margin() {
        return { bottom: popup.room().below, left: popup.completing && popup.tui.terminal.columns >= 56 ? 1 : 0 };
      },
    });
  }

  invalidate() {}

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta) this.host.press(event.wheelDelta < 0 ? "\x1b[A" : "\x1b[B");
    else if (event.type === "click" && event.button === "left") {
      const index = this.hits[event.y];
      if (index !== undefined) this.view()?.pick?.(index);
    } else return;
    return { handled: true };
  }

  render(width: number) {
    const view = this.view();
    if (!view) return [];
    const theme = this.theme();
    const fg = theme.fg.bind(theme);
    const room = this.room().rows;
    const frame = panel(theme, width);
    const pad = frame.inner >= 50 ? 2 : 1;
    const wide = Math.max(1, frame.inner - 2 * pad);
    const out: string[] = [frame.top];
    this.hits = [];
    const put = (line = "", index?: number, chosen = false) => {
      this.hits[out.length] = index;
      out.push(frame.row(line, pad, chosen));
    };

    const leave = view.leave ?? "Esc close";
    const about = view.brief && visibleWidth(view.title + view.about + leave) + 5 > wide ? view.brief : view.about;
    const title = badge(theme, view.title) + (about ? fg("muted", " " + clean(about)) : "");
    put(sides(title, binding(theme, leave), wide));

    // Reserve a footer, a bottom edge and at least one row of content. Give up
    // blank lines first when the prompt, terminal or current filter changes.
    const airy = room >= 16;
    if (airy) put();
    if (view.query) {
      const { text, ghost, results } = view.query;
      const count = view.rows?.length ?? 0;
      const place = results ? count + " shown" : count ? (view.selected ?? 0) + 1 + "/" + count : "";
      const filter = tail(clean(text), wide - visibleWidth(place) - 3);
      put(sides(fg("accent", "› ") + (text ? fg("text", filter) : fg("muted", ghost)), fg("muted", place), wide));
      if (airy) put();
    }
    const available = Math.max(1, room - out.length - 2 - Number(airy));
    const head = (view.head ?? []).flatMap(line => wrapTextWithAnsi(line, wide)).slice(0, Math.max(0, available - 1));
    const foot = view.foot ? wrapTextWithAnsi(fg("muted", view.foot), wide).slice(0, Math.max(0, available - head.length - 1)) : [];
    const gap = airy && available >= head.length + foot.length + 5;
    const space = available - head.length - foot.length - (gap ? Number(!!head.length) + Number(!!foot.length) : 0);
    const headAt = out.length;
    for (const line of head) put(line);
    if (gap && head.length) put();

    let position = "";
    if (view.rows) {
      const { rows, query } = view;
      const at = view.selected ?? 0;
      const details = space >= 4 && rows.some(row => row.detail);
      const spaced = query?.results && details && space >= 14;
      const unit = 1 + Number(details) + Number(!!spaced);
      const most = Math.max(1, Math.min(query ? 5 : 12, Math.floor((space + Number(!!spaced)) / unit)));
      this.first = Math.max(0, Math.min(Math.max(this.first, at - most + 1), at, rows.length - most));
      const start = out.length;
      const highlight = (text: string, color: Color) => {
        if (!query?.results || !query.text) return fg(color, text);
        const needle = query.text.trim();
        const index = text.replaceAll("İ", "i").toLowerCase().indexOf(needle.replaceAll("İ", "i").toLowerCase());
        if (index < 0 || !needle) return fg(color, text);
        const hit = text.slice(index, index + needle.length);
        return fg(color, text.slice(0, index)) + fill("found", fg("text", hit), visibleWidth(hit)) + fg(color, text.slice(index + hit.length));
      };
      rows.slice(this.first, this.first + most).forEach((row, i) => {
        const index = this.first + i;
        const chosen = index === at;
        const status = row.status ? fg(row.color ?? "muted", clean(row.status)) : "";
        const title = clean(row.title);
        const label = row.path ? tail(title, wide - 3 - (status ? visibleWidth(status) + 1 : 0)) : title;
        const mark = row.path ? pathMark(title, theme) : row.tool ? fg(row.color === "error" ? "error" : chosen ? "muted" : "dim",
          (row.color === "error" ? "✗" : icon(row.tool)) + "  ") : "";
        const name = highlight(label, "text");
        if (spaced && i) put();
        put(sides(mark + (chosen ? theme.bold(name) : name), status, wide), index, chosen);
        if (details) put(truncateToWidth((this.completing ? "  " : " ".repeat(visibleWidth(mark))) + highlight(clean(row.detail ?? ""), "muted"), wide, "…"), index, chosen);
      });
      if (!rows.length) {
        for (const line of wrapTextWithAnsi(fg("text", view.empty ?? "Nothing here."), wide).slice(0, space)) put(line);
      }
      // Keep the query at a stable height while the list narrows.
      if (query) while (out.length - start < most * unit - Number(!!spaced)) put();
    } else {
      const box = Math.max(1, wide - 2);
      const text = view.text?.(box) ?? [];
      const scroll = view.scroll ?? { offset: 0 };
      const inset = space >= 8 && space >= text.length + 2;
      const most = space - (inset ? 2 : 0);
      scroll.offset = Math.max(0, Math.min(scroll.offset, text.length - most));
      view.visibleText?.(text.length <= most && room >= 7 && width >= 26);
      if (text.length > most) {
        const range = `${scroll.offset + 1}–${scroll.offset + most}/${text.length}`;
        const progress = fg("muted", range) + " " + binding(theme, "j/k scroll");
        // The recipient and Send must stay visible even in a 40-column preview.
        if (head.length && !view.keys.some(key => stripTerminalSequences(key).includes("scroll"))) {
          out[headAt] = frame.row(sides(head[0], progress, wide), pad);
        } else position = range;
      }
      const inside = (line = "") => put(fill("base", " " + line, wide));
      if (inset) inside();
      for (const line of text.slice(scroll.offset, scroll.offset + most)) inside(line);
      if (inset) inside();
    }
    if (gap && foot.length) put();
    for (const line of foot) put(line);
    if (airy) put();
    const keys = [...view.keys];
    if (position) keys.unshift(fg("muted", position));
    while (keys.length > 1 && visibleWidth(view.hint + "  " + keys.join("   ")) > wide) keys.shift();
    put(sides(view.hint, keys.join("   "), wide));
    out.push(frame.bottom);
    return out;
  }
}
