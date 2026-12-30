/** The one pop-up design inside Pi: title strip, body and a footer, drawn over the conversation. */
import { basename } from "node:path";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { type OverlayHandle, stripTerminalSequences, truncateToWidth, type TUI, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type Color = Parameters<Theme["fg"]>[0];
// Surfaces of source-first-mocha.json. Pi's theme has no background token for most of them.
const surfaces = {
  base: "30;30;46", mantle: "24;24;37", panel: "39;39;59", surface: "49;50;68", selection: "57;48;78",
  // As in Neovim: a pane title where the keys go, and the line with the cursor.
  head: "41;37;60", line: "64;53;84",
};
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

/** The right side keeps its text; the left gives way. */
export function sides(left: string, right: string, width: number) {
  right = truncateToWidth(right, width, "…");
  left = truncateToWidth(left, Math.max(0, width - visibleWidth(right) - (right ? 1 : 0)), "…");
  return left + " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right))) + right;
}

/** The launcher names a session PROJECT-FINGERPRINT/TASK. A typed pi keeps its session's name and
    gets the task it joined from the environment. Any other name was chosen by hand. */
export function route(ctx: ExtensionContext) {
  const named = (process.env.SOURCE_FIRST_LEAD ?? ctx.sessionManager.getSessionName())?.match(/^(.+)-[0-9a-f]{12}\/(?:.*\/)?([^/]+)$/);
  const folder = clean(basename(ctx.cwd)) || "main";
  return { project: named ? clean(named[1]) : folder, lead: "pi:" + (named ? clean(named[2]) : folder) };
}

export type Row = { title: string; detail?: string; status?: string; color?: Color };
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
  query?: { text: string; ghost: string };
  pick?: (index: number) => void;
  // …or text in a box. The frame keeps the offset inside the text.
  text?: (width: number) => string[];
  scroll?: { offset: number };
  foot?: string;
};

/**
 * Draws a view above everything else. It never takes the focus: the editor keeps
 * every key, so an open pop-up cannot replace the draft, its cursor or its undo.
 */
export class Popup {
  private handle?: OverlayHandle;
  private first = 0;
  private hits: Array<number | undefined> = [];

  constructor(private tui: TUI, private theme: () => Theme, private view: () => View | undefined,
              private host: { focused: boolean; dock: () => number; press: (key: string) => void }) {}

  // Rows free above the input. Without enough of them, use the whole pane.
  private room() {
    const { rows } = this.tui.terminal;
    const above = rows - this.host.dock();
    return above >= 14 ? { rows: above, below: this.host.dock() } : { rows, below: 0 };
  }

  // Pi cannot change between its two screen modes while an overlay exists, so this one lives only while open.
  sync() {
    const open = this.host.focused && !!this.view();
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
      get width() {
        const { columns } = popup.tui.terminal;
        return Math.min(96, columns >= 56 ? columns - 4 : columns);
      },
      get margin() { return { bottom: popup.room().below }; },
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
    const inner = Math.max(1, width - 2);
    const pad = inner >= 50 ? "  " : " ";
    const wide = Math.max(1, inner - 2 * pad.length);
    const tall = room >= 24;
    const out: string[] = [];
    this.hits = [];
    const put = (line = "", surface: keyof typeof surfaces = "mantle", index?: number, bar: string = EDGES.side[0]) => {
      this.hits[out.length] = index;
      out.push(fill(surface, fg("accent", bar), 1) + fill(surface, line, inner) + fill(surface, fg("accent", EDGES.side[1]), 1));
    };
    const cap = ([left, line, right]: readonly string[], surface: keyof typeof surfaces) =>
      out.push(fill(surface, fg("accent", left + line.repeat(inner) + right), width));
    const rule = () => put(pad + fg(DIVIDER, "─".repeat(wide)));

    cap(EDGES.top, "panel");
    const leave = view.leave ?? "Esc close";
    const about = view.brief && visibleWidth(view.title + view.about + leave) + 6 > wide ? view.brief : view.about;
    put(pad + sides(theme.bold(fg("accent", clean(view.title) + "  /  " + clean(about))), fg("muted", leave), wide), "panel");
    if (tall) put("", "panel");
    if (view.query) {
      const { text, ghost } = view.query;
      const place = view.rows?.length ? fg("muted", (view.selected ?? 0) + 1 + "/" + view.rows.length) : "";
      put(pad + sides(fg("accent", "› ") + (text ? fg("text", text) : fg("muted", ghost)), place, wide));
      rule();
    }
    // Borders, title, search line and footer; the rest is for the body.
    let space = Math.max(1, room - (tall ? 6 : 5) - (view.query ? 2 : 0));
    let airy = space >= 12;
    const together = (view.head ?? []).join("   ");
    const head = (visibleWidth(together) <= wide ? [together] : view.head!).filter(Boolean)
      .flatMap(line => wrapTextWithAnsi(line, wide)).slice(0, Math.max(1, space - 2));

    if (view.rows) {
      const gap = airy && !view.query;
      if (gap) put();
      for (const line of head) put(pad + line);
      if (gap && head.length) put();
      space -= head.length + (gap ? 2 + Number(head.length > 0) : 0);
      // Title, detail and a blank line; short panes lose the blank, then the detail.
      const unit = space >= 8 ? 3 : space >= 4 ? 2 : 1;
      const most = Math.max(1, Math.min(view.query ? 8 : 12, Math.floor((space + Number(unit === 3)) / unit)));
      const at = view.selected ?? 0;
      this.first = Math.max(0, Math.min(Math.max(this.first, at - most + 1), at, view.rows.length - most));
      const shown = view.rows.slice(this.first, this.first + most);
      const start = out.length;
      const arrow = wide >= 32 ? 2 : 0;
      shown.forEach((row, i) => {
        const index = this.first + i;
        const chosen = index === at;
        const line = (text: string, mark = "  ") => put(pad + (arrow ? mark : "") + text, chosen ? "selection" : "mantle", index, chosen ? "▍" : undefined);
        const status = row.status ? fg(row.color ?? "muted", clean(row.status)) : "";
        line(sides(fg("text", clean(row.title)), status, wide - arrow), chosen ? fg("accent", "› ") : "  ");
        if (unit > 1) line(fg("muted", truncateToWidth(clean(row.detail ?? ""), wide - arrow, "…")));
        if (unit === 3 && i < shown.length - 1) put();
      });
      if (!shown.length) for (const line of wrapTextWithAnsi(fg("muted", view.empty ?? "Nothing here."), wide)) put(pad + line);
      // A filtered list keeps its height, so the pop-up does not jump while you type.
      if (view.query) while (out.length - start < Math.min(space, most * unit - Number(unit === 3))) put();
      if (gap) put();
    } else {
      const foot = view.foot ? wrapTextWithAnsi(fg("muted", view.foot), wide) : [];
      const box = Math.max(1, wide - 2);
      const text = view.text?.(box) ?? [];
      // Short panes give the padding to a long text.
      if (space < 20 && head.length + foot.length + text.length + 6 > space) airy = false;
      const most = Math.max(1, space - head.length - foot.length - (airy ? foot.length ? 6 : 5 : 0));
      const scroll = view.scroll ?? { offset: 0 };
      scroll.offset = Math.max(0, Math.min(scroll.offset, text.length - most));
      const end = Math.min(text.length, scroll.offset + most);
      if (text.length > most && head.length) {
        head[head.length - 1] = sides(head[head.length - 1], fg("muted", `${scroll.offset + 1}–${end}/${text.length} j/k`), wide);
      }
      if (airy) put();
      for (const line of head) put(pad + line);
      if (airy) put();
      const inside = (line = "") => put(pad + fill("base", " " + line, wide));
      if (airy) inside();
      for (const line of text.slice(scroll.offset, end)) inside(line);
      if (airy) inside();
      if (airy) put();
      for (const line of foot) put(pad + line);
      if (airy && foot.length) put();
    }
    rule();
    const keys = [...view.keys];
    const joined = () => keys.join(fg("muted", " · "));
    while (keys.length > 1 && visibleWidth(view.hint + joined()) >= wide) keys.shift();
    put(pad + sides(view.hint, joined(), wide));
    cap(EDGES.bottom, "mantle");
    return out;
  }
}
