/** A cursor in the conversation: move, search, select and yank with Vim's keys. It works on what is drawn and never
    changes it. */
import { execFile } from "node:child_process";
import { copyToClipboard, type ExtensionContext, ToolExecutionComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import {
  type Component, type Container, decodePrintableKey, isViewportTUI, matchesKey, ScrollView, sliceByColumn,
  stripTerminalSequences, type TUI, TuiAltScreen, truncateToWidth, visibleWidth,
} from "@earendil-works/pi-tui";
import { findCharMotionTarget, findWordMotionTarget, getLineGraphemes, reverseCharMotion } from "../package/motions.ts";
import { resolveDelimitedTextObjectRange, resolveWordTextObjectRange } from "../package/text-objects.ts";
import { type Part, parts, speaks, type Whole, wrap } from "./look.ts";
import { type Color, fill, surfaces } from "./modal.ts";

type Cut = { text: string; cell: number; code?: boolean };
type Piece = { row: number; cell: number; at: number }; // one drawn row of a line: its first cell, and the character there
type Line = {
  text: string; pieces: Piece[]; code?: boolean;
  full?: string; // the same without the … it was cut short with
  whole?: Whole; // what a call's first line is about
};
type Spot = { block: Block; line: number; at: number };
type Kind = "lines" | "to" | "before"; // what an operator takes: whole lines, up to and with the target, or up to it
type Hit = Array<{ row: number; from: number; to: number }>;
type Box = { scrollView?: unknown; rect: { y: number; height: number }; children: Box[] };

const FAR = 4000; // cells: only tables and rules still depend on the width
const HIT_LIMIT = 5000;
const MAUVE = "\x1b[38;2;203;166;247m", EDGE = `\x1b[38;2;${surfaces.edge}m`, CRUST = "\x1b[38;2;17;17;27m";
const image = (row: string) => /\x1b_G|\x1b\]1337;/.test(row);
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const same = (a: readonly string[], b: readonly string[]) => a === b || a.length === b.length && a.every((row, i) => row === b[i]);
const many = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
/** Where the character that covers this offset starts. */
const snap = (text: string, at: number) => {
  const all = getLineGraphemes(text);
  return (all.find(g => at < g.end) ?? all.at(-1))?.start ?? 0;
};
const next = (text: string, at: number) => getLineGraphemes(text).find(g => at < g.end)?.end ?? text.length;

/** The text of drawn rows: no margins, bars, fold marks, code indentation, quote marks or a diff's line numbers. */
function cut(rows: readonly string[], part: Part): Cut[] {
  const texts = rows.map(stripTerminalSequences);
  const first = texts.findIndex(row => row.trim());
  const shared = texts.filter(row => row.trim()).map(row => /^[ ▎]*/.exec(row)![0].length);
  const common = shared.length ? Math.min(...shared) : 1;
  const margin = (row: string) => part.margin?.(row) ?? common;
  const end = part.end?.();
  const numbers = (row: string) => part.gutter?.exec(row.slice(margin(row)))?.[0].length;
  const gutter = texts.map(numbers).find(Boolean); // the same on every row, so digits that start a wrapped row stay
  let fence: number | undefined;
  return texts.map((row, i) => {
    let cell = margin(row);
    if (part.framed && (!i || i === texts.length - 1)) return { text: "", cell };
    let text = (end && i === first ? sliceByColumn(row, 0, end, true) : part.folds ? row.replace(/ +[▸▾] *$/, "") : row).slice(cell).trimEnd();
    const drop = (n: number) => { text = text.slice(n); cell += n; };
    if (gutter && numbers(row) === gutter) drop(gutter);
    if (!part.markdown) return { text, cell };
    const indent = /^ */.exec(text)![0].length;
    if (fence !== undefined) {
      if (text === " ".repeat(fence) + "```") fence = undefined;
      else {
        drop(Math.min(indent, fence + 2));
        return { text, cell, code: true };
      }
    } else if (/^ *```[^`]*$/.test(text)) fence = indent;
    else if (!text.endsWith("│")) drop(/^(?:│ ?)*/.exec(text)![0].length); // a quote, not a table
    return { text, cell };
  });
}

/** Put wrapped rows back together. A wide drawing of the same text shows which rows were one line, so nothing is
    guessed: rows that do not add up to one of its lines stay apart. */
function unwrap(near: Cut[], far: Cut[]): Line[] {
  const lines: Line[] = [];
  let from = 0;
  for (let i = 0; i < near.length; i++) {
    const { text, cell, code } = near[i];
    const line: Line = { text, code, pieces: [{ row: i, cell, at: 0 }] };
    lines.push(line);
    if (!text) {
      if (far[from]?.text === "") from++;
      continue;
    }
    const wide = far.slice(from, from + 50), k = wide.findIndex(row => row.text.startsWith(text));
    if (k < 0) {
      if (text.endsWith("…")) line.full = wide.find(row => row.text.startsWith(text.slice(0, -1)))?.text;
      continue;
    }
    const whole = wide[k].text;
    const pieces = [...line.pieces];
    let at = text.length, j = i + 1;
    for (; at < whole.length && j < near.length; j++) {
      const rest = near[j].text.trimStart();
      const start = at + /^\s*/.exec(whole.slice(at))![0].length;
      if (!rest || !whole.startsWith(rest, start)) break;
      pieces.push({ row: j, cell: near[j].cell + near[j].text.length - rest.length, at: start });
      at = start + rest.length;
    }
    if (at < whole.length) continue;
    from += k + 1;
    Object.assign(line, { text: whole, pieces });
    i = j - 1;
  }
  return lines;
}

/** One message, tool call or notice. */
class Block {
  index = -1;
  row = 0;
  rows: readonly string[] = [];
  width = 0;
  private read?: { rows: readonly string[]; lines: Line[]; at: Array<[number, number]> };
  constructor(readonly self: Component) {}

  private get text() {
    if (this.read && same(this.read.rows, this.rows)) return this.read;
    const { rows, width } = this;
    let all = parts(this.self);
    if (all.reduce((n, part) => n + part.draw(width).length, 0) !== rows.length) all = [{ draw: () => rows }];
    const lines: Line[] = [];
    let row = 0;
    for (const part of all) {
      const drawn = part.draw(width);
      const near = cut(drawn, part);
      let far: Cut[] = [];
      const words = near.filter(row => row.text);
      if ((words.length > 1 || words[0]?.text.endsWith("…")) && drawn.length < 5000 && !drawn.some(image)) {
        far = cut(part.draw(FAR), part);
        part.draw(width); // what it keeps for the next frame, and for clicks
      }
      const found = unwrap(near, far);
      const title = found.find(line => line.text);
      if (title) title.whole = part.whole?.();
      for (const line of found) for (const piece of line.pieces) piece.row += row;
      lines.push(...found);
      row += drawn.length;
    }
    const at: Array<[number, number]> = [];
    lines.forEach((line, i) => line.pieces.forEach((piece, j) => { at[piece.row] = [i, j]; }));
    return this.read = { rows, lines, at };
  }
  get lines() { return this.text.lines; }
  /** The line on one of its rows, and which part of it. */
  on(row: number) { return this.text.at[row] ?? [0, 0]; }
  /** Its first and last line with text. What is around them is air, not text. */
  get body() {
    const filled = this.lines.flatMap((line, i) => line.text ? [i] : []);
    return [filled[0] ?? 0, filled.at(-1) ?? -1];
  }
}

// Pi has no hook for either, so its screen is wrapped once per process, like the messages.
let reading: Reader | undefined;
wrap(ScrollView, "view.updateLayout", (self, original, args) => {
  const reader = reading?.on(self) ? reading : undefined;
  reader?.wheeled(self.scrollTop);
  original(...args);
  reader?.settle();
});
wrap(TuiAltScreen, "screen.applySelection", (self, original, args) => {
  const screen: string[] = original(...args);
  return reading ? reading.paint(screen, args[1] ?? self.currentLayout) : screen;
});
// Pi's own button for the latest message would cover the line with the cursor. The row above the prompt says it instead.
wrap(TuiAltScreen, "screen.compositeScrollToEndIndicator", (self, original, args) => {
  if (!reading) return original(...args);
  self.scrollToEndIndicatorRect = undefined;
  return args[0];
});

export class Reader {
  open = false;
  private view!: ScrollView;
  private known = new WeakMap<Component, Block>();
  private blocks: Block[] = [];
  private content: readonly string[] = [];
  private width = 0;
  private top = 0;
  private height = 0;
  private held = 0; // the cursor's row on the screen; it stays there while text arrives or folds
  private seen = 0; // how far down you have read
  private cursor!: Spot;
  private start!: Spot;
  private mode: "" | "v" | "V" = "";
  private want = 0;
  private prefix = "";
  private count = "";
  private times = 1;
  private yanking = false;
  private found?: { content: readonly string[]; query: string; hits: Hit[] };
  private query = "";
  private back = false;
  private typing?: { from: Spot; query: string; back: boolean };
  private sought?: { motion: "f" | "F" | "t" | "T"; char: string };
  private flash?: { from: Spot; to: Spot; lines: boolean };
  private note?: [text: string, color: Color];
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private ctx: ExtensionContext, private tui: TUI, private host: {
    /** Whether the keys would come here: no pop-up is open and Pi shows no dialog. */
    ready: () => boolean;
    focused: () => boolean;
    insert: () => void;
    /** Keep a yank for p in the prompt. */
    keep: (text: string) => void;
    results: (query: string) => void;
    visit: (text: string, at: number) => void;
  }) {}

  on(view: unknown) { return this.open && view === this.view; }

  enter() {
    try { this.begin(); } catch { this.ctx.ui.notify("The conversation cannot be read in this version of Pi.", "warning"); }
  }
  private begin() {
    const { TMUX_PANE: pane } = process.env;
    const view = isViewportTUI(this.tui) && (this.tui as unknown as { currentLayout?: { primaryScrollView?: unknown } }).currentLayout?.primaryScrollView;
    // In Pi's regular mode the terminal keeps the conversation, so its own copy mode reads it.
    if (!(view instanceof ScrollView)) {
      if (pane) execFile("tmux", ["copy-mode", "-t", pane], { timeout: 1000 }, () => {});
      return;
    }
    this.view = view;
    this.content = [];
    this.top = view.scrollTop;
    this.height = view.viewportHeight;
    this.index();
    if (!this.blocks.length || !this.height) return;
    const inside = (spot?: Spot) => spot && this.blocks[spot.block.index] === spot.block && this.row(spot) >= this.top && this.row(spot) < this.top + this.height;
    if (!inside(this.cursor)) {
      const near = this.blocks.filter(({ self, row, rows }) => speaks(self) && row < this.top + this.height && row + rows.length > this.top);
      this.cursor = near.map(block => ({ block, line: block.body[0], at: 0 })).findLast(inside) ?? this.spot(this.top + this.height - 1, 0);
    }
    this.fix();
    this.want = this.cell();
    this.held = this.row() - this.top;
    this.seen = this.content.length;
    this.open = true;
    reading = this;
    view.scrollTo(this.top, { disableFollow: true });
    this.tui.requestRender();
  }

  leave() {
    if (!this.open) return;
    this.open = false;
    if (reading === this) reading = undefined;
    clearTimeout(this.timer);
    this.mode = this.prefix = this.count = this.query = "";
    this.yanking = false;
    this.typing = this.flash = this.note = undefined;
    // Follow the conversation again from its end. Anywhere else, what you were reading stays beside your answer.
    if (this.top + this.height >= this.content.length) this.view.scrollToEnd();
    this.tui.requestRender();
  }

  /** Find where everything is drawn now. */
  private index() {
    const page = this.view.children[0] as Container;
    const width = this.view.getContentWidth(this.tui.terminal.columns);
    const content = page.render(width);
    if (content === this.content && width === this.width) return false;
    const chat = page.children.at(-1) as Container;
    let row = page.children.slice(0, -1).reduce((n, child) => n + child.render(width).length, 0);
    this.blocks = [];
    for (const self of chat.children) {
      const rows = self.render(width);
      if (!rows.length) continue;
      const block = this.known.get(self) ?? new Block(self);
      this.known.set(self, block);
      this.blocks.push(Object.assign(block, { index: this.blocks.length, row, rows, width }));
      row += rows.length;
    }
    if (row !== content.length) this.blocks = [];
    this.content = content;
    this.width = width;
    return true;
  }

  private line(spot = this.cursor) { return spot.block.lines[spot.line]; }
  private piece(spot = this.cursor) { return this.line(spot).pieces.findLast(piece => piece.at <= spot.at)!; }
  private row(spot = this.cursor) { return spot.block.row + this.piece(spot).row; }
  private cell(spot = this.cursor) {
    const { cell, at } = this.piece(spot);
    return cell + visibleWidth(this.line(spot).text.slice(at, spot.at));
  }
  private block(row: number) {
    let low = 0, high = this.blocks.length - 1;
    while (low < high) {
      const middle = low + high + 1 >> 1;
      if (this.blocks[middle].row <= row) low = middle; else high = middle - 1;
    }
    return this.blocks[low];
  }
  /** What is drawn at a row and cell, or the nearest text on that row. */
  private spot(row: number, cell: number): Spot {
    const block = this.block(row);
    const [line, part] = block.on(clamp(row - block.row, 0, block.rows.length - 1));
    const { text, pieces } = block.lines[line];
    const from = pieces[part], end = pieces[part + 1]?.at ?? text.length;
    let at = from.at, used = from.cell;
    for (const g of getLineGraphemes(text.slice(from.at, end).trimEnd())) {
      at = from.at + g.start;
      used += visibleWidth(text.slice(at, from.at + g.end));
      if (cell < used) break;
    }
    return { block, line, at };
  }
  private fix() {
    const { block } = this.cursor;
    if (this.blocks[block.index] !== block) this.cursor = this.spot(this.top + this.held, this.want); // compacted, or another branch
    for (const spot of this.mode ? [this.cursor, this.start] : [this.cursor]) {
      spot.line = clamp(spot.line, 0, spot.block.lines.length - 1);
      spot.at = snap(this.line(spot).text, spot.at);
    }
    if (this.mode && this.blocks[this.start.block.index] !== this.start.block) this.mode = "";
  }
  /** Rows kept around the cursor, as scrolloff does, except at the very start and end. */
  private get gap() { return Math.min(3, this.height - 1 >> 1); }
  private inside(row: number, top = this.top) {
    const end = top + this.height >= this.content.length;
    return clamp(row, top ? top + this.gap : 0, end ? this.content.length - 1 : top + this.height - 1 - this.gap);
  }
  private order(a: Spot, b: Spot) { return a.block.index - b.block.index || a.line - b.line || a.at - b.at; }

  /** Before Pi lays out a frame: the wheel or the scrollbar moved the page, so the cursor stays on it. */
  wheeled(top: number) {
    if (top === this.top) return;
    const row = this.row(), now = this.inside(row, top);
    if (now !== row) this.cursor = this.spot(now, this.want);
    this.top = top;
    this.held = now - top;
  }
  /** After it: text arrived, folded or wrapped anew. */
  settle() {
    this.index();
    this.height = this.view.viewportHeight;
    if (!this.blocks.length || !this.height) return this.leave();
    this.fix();
    this.scroll(this.row() - clamp(this.held, 0, this.height - 1), false);
  }
  private scroll(top: number, draw = true) {
    this.view.scrollTo(top, { disableFollow: true });
    this.top = this.view.scrollTop;
    this.held = this.row() - this.top;
    if (this.top + this.height >= this.content.length) this.seen = this.content.length;
    if (draw) this.tui.requestRender();
  }
  private go(spot: Spot, how: "near" | "top" | "middle" | "bottom" = "near") {
    this.cursor = spot;
    this.fix();
    const { gap } = this, row = this.row(), last = this.height - 1;
    const far = row < this.top - last || row > this.top + 2 * last;
    this.scroll(how === "top" ? row - gap : how === "bottom" ? row - last + gap : how === "middle" || far ? row - (last >> 1)
      : clamp(this.top, row - last + gap, row - gap));
  }

  /** The next line in one direction, or the next one with text. */
  private beside(spot: Spot, step: 1 | -1, any = false): Spot | undefined {
    for (let { block, line } = spot; ;) {
      line += step;
      if (!block.lines[line]) {
        block = this.blocks[block.index + step];
        if (!block) return;
        line = step > 0 ? 0 : block.lines.length - 1;
      }
      if (any || block.lines[line].text) return { block, line, at: 0 };
    }
  }
  private word(spot: Spot, key: string): Spot | undefined {
    const { text } = this.line(spot);
    const kind = key < "a" ? "WORD" : "word";
    if (key === "b" || key === "B") {
      if (/\S/.test(text.slice(0, spot.at))) return { ...spot, at: findWordMotionTarget(text, spot.at, "backward", "start", kind) };
      const above = this.beside(spot, -1);
      if (!above) return;
      const words = this.line(above).text;
      return { ...above, at: findWordMotionTarget(words + " ", words.length, "backward", "start", kind) };
    }
    const end = key === "e" || key === "E";
    const at = findWordMotionTarget(text, spot.at, "forward", end ? "end" : "start", kind);
    if (at < text.length && at > spot.at) return { ...spot, at };
    const below = this.beside(spot, 1);
    if (!below) return { ...spot, at: text.length };
    const words = this.line(below).text;
    return { ...below, at: end ? findWordMotionTarget(" " + words, 0, "forward", "end", kind) - 1 : /^\s*/.exec(words)![0].length };
  }
  /** The start of a message in one direction: yours or Pi's, or only yours. */
  private message(spot: Spot, step: 1 | -1, yours = false): Spot | undefined {
    for (let i = spot.block.index; this.blocks[i]; i += step) {
      const { self } = this.blocks[i];
      if (!speaks(self) || yours && !(self instanceof UserMessageComponent)) continue;
      const start = { block: this.blocks[i], line: this.blocks[i].body[0], at: 0 };
      if (this.order(start, { ...spot, at: 0 }) * step > 0) return start;
    }
  }

  private motion(keys: string, n: number): [Spot, Kind] | undefined {
    const { cursor } = this;
    const { text } = this.line();
    const along = (at: number, kind: Kind = "before"): [Spot, Kind] => [{ ...cursor, at }, kind];
    const down = (rows: number): [Spot, Kind] => [this.spot(clamp(this.row() + rows, this.blocks[0].row, this.content.length - 1), this.want), "lines"];
    const times = (step: (spot: Spot) => Spot | undefined) => {
      let spot = cursor;
      for (let i = 0; i < n; i++) spot = step(spot) ?? spot;
      return spot;
    };
    const page = Math.max(1, this.height - 2), half = Math.max(1, this.height >> 1);
    const seek = (motion: NonNullable<Reader["sought"]>["motion"], again: boolean): [Spot, Kind] | undefined => {
      const at = findCharMotionTarget(text, cursor.at, motion, this.sought!.char, again, n);
      return at === null ? undefined : along(at, /[ft]/.test(motion) ? "to" : "before");
    };
    switch (keys) {
      case "h": case "left": case "backspace": return along(times(spot => ({ ...spot, at: snap(text, Math.max(0, spot.at - 1)) })).at);
      case "l": case "right": return along(times(spot => ({ ...spot, at: next(text, spot.at) })).at);
      case "j": case "down": return down(n);
      case "k": case "up": return down(-n);
      case "0": case "home": return along(0);
      case "^": case "_": return along(/^\s*/.exec(text)![0].length);
      case "$": case "end": return along(snap(text, text.length), "to");
      case "w": case "W": case "b": case "B": return [times(spot => this.word(spot, keys)), "before"];
      case "e": case "E": return [times(spot => this.word(spot, keys)), "to"];
      case "gg": case "ctrl+home": return [this.beside({ block: this.blocks[0], line: -1, at: 0 }, 1) ?? cursor, "lines"];
      case "G": case "ctrl+end": {
        const block = this.blocks.at(-1)!;
        return [this.beside({ block, line: block.lines.length, at: 0 }, -1) ?? cursor, "lines"];
      }
      case "H": return [this.spot(this.inside(0), this.want), "lines"];
      case "M": return [this.spot(this.top + (Math.min(this.height, this.content.length) >> 1), this.want), "lines"];
      case "L": return [this.spot(this.inside(Infinity), this.want), "lines"];
      case "ctrl+d": return down(half);
      case "ctrl+u": return down(-half);
      case "ctrl+f": case "pageDown": return down(n * page);
      case "ctrl+b": case "pageUp": return down(-n * page);
      case "[[": return [times(spot => this.message(spot, -1)), "before"];
      case "]]": return [times(spot => this.message(spot, 1)), "before"];
      case "ctrl+up": return [times(spot => this.message(spot, -1, true)), "before"];
      case "ctrl+down": return [times(spot => this.message(spot, 1, true)), "before"];
      case "{": case "}": {
        const step = keys === "}" ? 1 : -1;
        const empty = (row: number) => /^[\s▎▄▀]*$/.test(stripTerminalSequences(this.content[row] ?? ""));
        let row = this.row();
        for (let i = 0; i < n; i++) {
          while (this.content[row + step] !== undefined && empty(row)) row += step;
          while (this.content[row + step] !== undefined && !empty(row)) row += step;
        }
        return [this.spot(row, 0), "before"];
      }
      case ";": case ",": return this.sought && seek(keys === ";" ? this.sought.motion : reverseCharMotion(this.sought.motion), true);
      case "n": case "N": {
        let spot = cursor;
        for (let i = 0; i < n; i++) spot = this.seek(spot, (keys === "n") !== this.back) ?? spot;
        return [spot, "before"];
      }
    }
    if (/^[fFtT]./u.test(keys)) {
      this.sought = { motion: keys[0] as "f", char: keys.slice(1) };
      return seek(this.sought.motion, false);
    }
  }

  /** Text objects: a word, what is between quotes or brackets, a paragraph, a block of code, a message. */
  private object(keys: string, n: number): { from: Spot; to: Spot; lines: boolean } | undefined {
    const { cursor } = this, { block } = cursor, { text } = this.line();
    const [around, what] = [keys[0] as "i" | "a", keys.slice(1)];
    if (what === "p" || what === "c" || what === "m") {
      const belongs = (line?: Line) => !!line && (what === "p" ? !!line.text : what === "c" ? !!line.code : true);
      if (!belongs(this.line())) return;
      let from = cursor.line, to = cursor.line;
      while (belongs(block.lines[from - 1])) from--;
      while (belongs(block.lines[to + 1])) to++;
      if (what === "m") [from, to] = block.body;
      return { from: { block, line: from, at: 0 }, to: { block, line: to, at: 0 }, lines: true };
    }
    const range = /^w$/i.test(what) ? resolveWordTextObjectRange(text, 0, cursor.at, around, n, what === "W" ? "WORD" : "word")
      : resolveDelimitedTextObjectRange(text, cursor.at, around, what);
    if (!range || range.endAbs <= range.startAbs) return;
    return { from: { ...cursor, at: range.startAbs }, to: { ...cursor, at: snap(text, range.endAbs - 1) }, lines: false };
  }

  private get selection() {
    if (!this.mode) return this.flash;
    const [from, to] = [this.start, this.cursor].sort((a, b) => this.order(a, b));
    return { from, to, lines: this.mode === "V" };
  }
  private take({ from, to, lines }: NonNullable<Reader["flash"]>) {
    const { whole } = this.line(from);
    if (lines && whole && from.block === to.block && from.line === to.line) return [whole.text];
    const out: string[] = [];
    for (let i = from.block.index; i <= to.block.index; i++) {
      const block = this.blocks[i], [first, last] = block.body;
      for (let n = block === from.block ? from.line : 0; n <= (block === to.block ? to.line : block.lines.length - 1); n++) {
        const line = block.lines[n];
        const end = !lines && block === to.block && n === to.line ? next(line.text, to.at) : line.text.length;
        let text = end < line.text.length ? line.text.slice(0, end) : line.full ?? line.text;
        if (!lines && block === from.block && n === from.line) {
          // To the end of a command: as it was typed, with its own line breaks.
          const { at = Infinity, text: typed = "" } = end < line.text.length ? {} : line.whole ?? {};
          text = at <= from.at && typed.startsWith(line.text.slice(at, from.at)) ? typed.slice(from.at - at) : text.slice(from.at);
        }
        // The rows of air around messages are not text. One empty line stands for them, between two that are.
        if (n >= first && n <= last) out.push(text);
        else if (out.at(-1)) out.push("");
      }
    }
    if (to.line > to.block.body[1] && out.at(-1) === "") out.pop();
    return out;
  }
  private yank(range: NonNullable<Reader["flash"]>) {
    const taken = this.take(range);
    if (!taken.length) return this.say("Nothing to yank here", "muted");
    const text = taken.join("\n") + (range.lines ? "\n" : "");
    const whole = range.lines && taken.length === 1 ? this.line(range.from).whole : undefined;
    const what = whole && taken[0] === whole.text ? whole.name : this.size(taken, range.lines);
    this.host.keep(text);
    this.mode = "";
    this.flash = range;
    setTimeout(() => { this.flash = undefined; this.tui.requestRender(); }, 180);
    this.go(range.lines ? { ...range.from, at: this.cursor.at } : range.from);
    copyToClipboard(text).then(() => this.say("Yanked " + what, "toolTitle"),
      () => this.say("No clipboard here; p in your message pastes it", "error"));
  }
  private size(taken: string[], lines: boolean) {
    return lines || taken.length > 1 ? many(taken.length, "line") : many(getLineGraphemes(taken[0] ?? "").length, "character");
  }
  private say(text: string, color: Color) {
    if (!this.open) return;
    clearTimeout(this.timer);
    this.note = [text, color];
    this.timer = setTimeout(() => { this.note = undefined; this.tui.requestRender(); }, 2000);
    this.tui.requestRender();
  }

  /** The rows that start with a sign of the conversation, and its cells. The same sign in the words themselves is text. */
  private get signs() {
    const signs = new Map<number, number>();
    for (const { self, row, rows, width } of this.blocks) {
      if (!speaks(self)) continue;
      let at = row;
      for (const part of parts(self)) {
        const first = at + Number(!!part.framed);
        if (part.sign && stripTerminalSequences(this.content[first] ?? "").startsWith(part.sign)) signs.set(first, part.sign.length);
        at += part.draw(width).length;
      }
      if (at !== row + rows.length) for (let i = row; i < at; i++) signs.delete(i); // drawn in another way
    }
    return signs;
  }
  /** Every match in the drawn text. A phrase may continue on the next row. */
  private get hits() {
    const { content, query } = this;
    if (this.found?.content === content && this.found.query === query) return this.found.hits;
    const hits: Hit[] = [];
    const wanted = query.replace(/\s+/g, " ");
    if (wanted.trim()) {
      const rows = content.map(row => stripTerminalSequences(row).trimEnd());
      const { signs } = this, starts: number[] = [];
      const leads = rows.map((row, i) => {
        const sign = Math.min(row.length, signs.get(i) ?? 0);
        return sign + /^[\s▎│]*/.exec(row.slice(sign))![0].length;
      });
      let all = "";
      rows.forEach((row, i) => { starts.push(all.length); all += row.slice(leads[i]) + " "; });
      const fold = wanted === wanted.toLowerCase();
      if (fold) all = all.toLowerCase();
      for (let row = 0, at = all.indexOf(wanted); at >= 0 && hits.length < HIT_LIMIT; at = all.indexOf(wanted, at + wanted.length)) {
        while (starts[row + 1] <= at) row++;
        const hit: Hit = [];
        for (let r = row; r < rows.length && starts[r] < at + wanted.length; r++) {
          const cells = (offset: number) => visibleWidth(rows[r].slice(0, leads[r] + clamp(offset - starts[r], 0, rows[r].length - leads[r])));
          const [from, to] = [cells(at), cells(at + wanted.length)];
          if (to > from) hit.push({ row: r, from, to });
        }
        if (hit.length) hits.push(hit);
      }
    }
    this.found = { content, query, hits };
    return hits;
  }
  private seek(from: Spot, forward: boolean): Spot | undefined {
    const row = this.row(from), cell = this.cell(from), { hits } = this;
    const beyond = ([hit]: Hit) => forward ? hit.row > row || hit.row === row && hit.from > cell : hit.row < row || hit.row === row && hit.from < cell;
    const hit = (forward ? hits.find(beyond) ?? hits[0] : hits.findLast(beyond) ?? hits.at(-1))?.[0];
    return hit && this.spot(hit.row, hit.from);
  }
  private type(data: string) {
    const { typing } = this;
    if (!typing) return;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || matchesKey(data, "backspace") && !this.query) {
      this.typing = undefined;
      this.query = typing.query;
      this.back = typing.back;
      return this.go(typing.from, "middle");
    }
    if (matchesKey(data, "enter")) {
      this.typing = undefined;
      if (!this.hits.length) this.say(this.query ? "Not found: " + this.query + " (shown text)" : "Nothing to search for", "warning");
      return this.tui.requestRender();
    }
    if (matchesKey(data, "backspace")) this.query = this.query.slice(0, snap(this.query, this.query.length));
    else if (matchesKey(data, "ctrl+u")) this.query = "";
    else if (matchesKey(data, "ctrl+w")) this.query = this.query.replace(/\S*\s*$/, "");
    else this.query += (decodePrintableKey(data) ?? data).replace(/\x1b\[20[01]~/g, "").replace(/[\x00-\x1f\x7f-\x9f].*$/s, "");
    this.go(this.seek(typing.from, !this.back) ?? typing.from);
  }

  private press(keys: string) {
    if (!this.prefix && (this.count ? /^\d$/ : /^[1-9]$/).test(keys)) { this.count += keys; return; }
    keys = this.prefix + keys;
    if (/^[gz[\]fFtT]$/.test(keys) || /^[ia]$/.test(keys) && (this.mode || this.yanking)) { this.prefix = keys; return; }
    const { yanking } = this;
    const n = clamp((Number(this.count) || 1) * this.times, 1, 9999);
    this.prefix = this.count = "";
    this.times = 1;
    this.yanking = false;
    if (keys === "y" && !this.mode && !yanking) { this.yanking = true; this.times = n; return; }

    if (this.mode && /^[yY]$/.test(keys)) return this.yank({ ...this.selection!, lines: this.mode === "V" || keys === "Y" });
    if (yanking && keys === "y" || keys === "Y") {
      let to = this.cursor;
      for (let i = 1; i < n; i++) to = this.beside(to, 1, true) ?? to;
      return this.yank({ from: this.cursor, to, lines: true });
    }
    const object = (this.mode || yanking) && /^[ia]./.test(keys) ? this.object(keys, n) : undefined;
    if (object) {
      if (yanking) return this.yank(object);
      this.start = object.from;
      if (object.lines) this.mode = "V";
      return this.go(object.to);
    }
    if (yanking && /^[jk]$/.test(keys)) { // whole lines, however many rows they fill
      let to = this.cursor;
      for (let i = 0; i < n; i++) to = this.beside(to, keys === "j" ? 1 : -1, true) ?? to;
      const [from, last] = [this.cursor, to].sort((a, b) => this.order(a, b));
      return this.yank({ from, to: last, lines: true });
    }
    const target = this.motion(keys, n);
    if (target) {
      const [spot, kind] = target;
      if (yanking) {
        const [from, to] = [this.cursor, spot].sort((a, b) => this.order(a, b));
        if (kind !== "before") return this.yank({ from, to, lines: kind === "lines" });
        if (!this.order(from, to)) return;
        // Up to the target: the character before it, on the line above when only indentation is.
        const end = /\S/.test(this.line(to).text.slice(0, to.at)) || from.line === to.line && from.block === to.block
          ? { ...to, at: to.at - 1 } : { ...this.beside(to, -1)!, at: Infinity };
        return this.yank({ from, to: { ...end, at: snap(this.line(end).text, end.at) }, lines: false });
      }
      const { top } = this, row = this.row();
      this.go(spot, /^(\[\[|\]\]|ctrl\+up|ctrl\+down)$/.test(keys) ? "top" : "near");
      if (/^ctrl\+[dufb]$|^page/.test(keys)) this.scroll(top + this.row() - row); // the page moves with the cursor
      else if (/^(gg|ctrl\+home)$/.test(keys)) this.scroll(0);
      else if (/^(G|ctrl\+end)$/.test(keys)) this.scroll(this.content.length);
      if (/^(\$|end)$/.test(keys)) this.want = Infinity;
      else if (kind !== "lines" || /^(gg|G|ctrl\+(home|end))$/.test(keys)) this.want = this.cell();
      return;
    }
    switch (keys) {
      case "v": case "V":
        if (this.mode === keys) this.mode = "";
        else {
          if (!this.mode) this.start = { ...this.cursor };
          this.mode = keys;
        }
        break;
      case "o": case "O":
        if (this.mode) [this.start, this.cursor] = [this.cursor, this.start];
        this.go(this.cursor);
        break;
      case "/": case "?":
        this.typing = { from: { ...this.cursor }, query: this.query, back: this.back };
        this.back = keys === "?";
        this.query = "";
        break;
      case "*": case "#": {
        const range = resolveWordTextObjectRange(this.line().text, 0, this.cursor.at, "i");
        const word = range ? this.line().text.slice(range.startAbs, range.endAbs).trim() : "";
        if (!word) break;
        this.query = word;
        this.back = keys === "#";
        this.go(this.seek(this.cursor, !this.back) ?? this.cursor);
        break;
      }
      case "zz": case "z.": this.go(this.cursor, "middle"); break;
      case "zt": this.go(this.cursor, "top"); break;
      case "zb": case "z-": this.go(this.cursor, "bottom"); break;
      case "ctrl+e": case "ctrl+y":
        this.wheeled(clamp(this.top + (keys === "ctrl+e" ? n : -n), 0, Math.max(0, this.content.length - this.height)));
        this.scroll(this.top);
        break;
      case "enter": this.click(); break;
      case "gf": this.host.visit(this.line().text, this.cursor.at); break;
      case "i": case "a": case "I": case "A":
        this.leave();
        this.host.insert();
        break;
      case "q": this.leave(); break;
    }
    this.tui.requestRender();
  }
  /** What a click on the cursor would do: open or close a tool call, thinking or attached source. */
  private click() {
    const { self, row, rows } = this.cursor.block;
    const x = this.cell(), y = this.row() - row;
    self.handleMouse?.({
      type: "click", button: "left", x, y, screenX: x, screenY: this.held, width: this.width, height: rows.length,
      shift: false, alt: false, ctrl: false, clickCount: 1,
    });
  }

  /** Whether the next key belongs to something half typed. */
  get waiting() { return !!(this.typing || this.prefix || this.yanking); }

  /** Whether the key was for the conversation. */
  input(data: string) {
    if (this.index()) this.fix();
    if (matchesKey(data, "ctrl+alt+t")) this.host.results(this.query);
    else if (this.typing) this.type(data);
    else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+[")) {
      if (this.prefix || this.count || this.yanking) {
        this.prefix = this.count = "";
        this.times = 1;
        this.yanking = false;
      } else if (this.mode) this.mode = "";
      else this.leave();
    } else {
      const typed = decodePrintableKey(data) ?? (/^[^\x00-\x1f\x7f-\x9f\x1b]+$/.test(data) ? data : undefined);
      const named = ["enter", "backspace", "up", "down", "left", "right", "home", "end", "pageUp", "pageDown", "ctrl+home", "ctrl+end",
        "ctrl+up", "ctrl+down", "ctrl+d", "ctrl+u", "ctrl+f", "ctrl+b", "ctrl+e", "ctrl+y"] as const;
      if (typed !== undefined) for (const { segment } of new Intl.Segmenter().segment(typed)) this.press(segment);
      else {
        const key = named.find(key => matchesKey(data, key));
        if (!key) return false;
        this.press(key);
      }
    }
    this.tui.requestRender();
    return true;
  }

  /** Whether text arrived below what you have seen. */
  get news() { return this.open && this.content.length > this.seen; }

  private position(at: number) {
    return (at + 1) + " of " + this.hits.length + (this.hits.length === HIT_LIMIT ? "+" : "");
  }

  /** What is being typed or was just done, the keys that work now, and where a search or a selection stands. */
  status(): { says?: string; keys: string[]; right?: string } {
    const { theme } = this.ctx.ui;
    const { hits, query } = this;
    const at = query ? this.hit() : -1;
    if (this.typing) return {
      says: theme.fg("text", (this.back ? "?" : "/") + query) + theme.inverse(" "),
      right: !query ? "" : hits.length ? theme.fg("text", this.position(at)) : theme.fg("muted", "not in shown text"),
      keys: [...(query && !hits.length ? [] : ["Enter go"]), "Ctrl-Alt-T results", "Esc cancel"],
    };
    const pending = (this.times > 1 ? this.times : "") + (this.yanking ? "y" : "") + this.count + this.prefix;
    const says = this.note ? theme.fg(this.note[1], this.note[0]) : pending ? theme.fg("text", pending) : undefined;
    if (this.mode) return {
      says, right: theme.fg("text", this.size(this.take(this.selection!), this.mode === "V")), keys: ["y yank", "o other end", "Esc cancel"],
    };
    const { self } = this.cursor.block;
    const call = self instanceof ToolExecutionComponent && this.cursor.line === this.cursor.block.body[0];
    return {
      says, right: at >= 0 ? theme.fg("muted", (this.back ? "?" : "/") + query) + "  " + theme.fg("text", this.position(at)) : "",
      keys: [
        ...(at >= 0 ? ["n N next"] : []),
        ...(call ? ["Enter " + ((self as unknown as { expanded: boolean }).expanded ? "close" : "open")] : []),
        ...(query ? ["Ctrl-Alt-T results"] : ["[[ ]] message", "/ find", "v V select"]),
        ...(call ? ["Ctrl-O all"] : []), "Esc back",
      ],
    };
  }
  private hit() {
    const row = this.row(), cell = this.cell();
    return this.hits.findIndex(([first]) => first.row === row && first.from === cell);
  }

  /** The cells of one row that are selected. */
  private cells(row: number): [number, number] | undefined {
    const { selection } = this;
    if (!selection) return;
    const { from, to, lines } = selection;
    const block = this.block(row), [line, part] = block.on(row - block.row);
    const here = { block, line, at: 0 };
    if (this.order(here, { ...from, at: 0 }) < 0 || this.order(here, { ...to, at: 0 }) > 0) return;
    if (lines) return [1, this.width];
    const { text, pieces } = block.lines[line];
    const { at, cell } = pieces[part];
    const edge = (pieces[part + 1]?.at ?? text.length);
    const a = Math.max(at, block === from.block && line === from.line ? from.at : 0);
    const b = Math.min(edge, block === to.block && line === to.line ? next(text, to.at) : text.length);
    if (!text) return [cell, cell + 1];
    const width = (end: number) => cell + visibleWidth(text.slice(at, end).trimEnd());
    return b > a ? [cell + visibleWidth(text.slice(at, a)), width(b)] : undefined;
  }

  paint(screen: string[], layout?: { root: Box }) {
    if (!layout || !this.host.ready()) return screen;
    const find = (box: Box): Box | undefined => box.scrollView === this.view ? box : box.children.map(find).find(Boolean);
    const box = find(layout.root);
    if (!box) return screen;
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const focused = this.host.focused();
    const width = this.tui.terminal.columns;
    const ink = (line: string, from: number, to: number, style: (text: string) => string) => {
      const text = truncateToWidth(stripTerminalSequences(sliceByColumn(line, from, to - from, true)), to - from, "", true);
      return sliceByColumn(line, 0, from, true) + "\x1b[0m" + style(text) + "\x1b[0m" + sliceByColumn(line, to, Math.max(0, width - to), true);
    };
    const chosen = (text: string) => fill("selection", fg("text", text), visibleWidth(text));
    const cursor = this.row(), cell = this.cell(), { text } = this.line();
    const size = Math.max(1, visibleWidth(text.slice(this.cursor.at, next(text, this.cursor.at))));
    const marks = new Map<number, Array<{ from: number; to: number; here: boolean }>>();
    if (this.query) {
      const at = this.hit();
      this.hits.forEach((hit, i) => { for (const { row, ...range } of hit) {
        if (row >= this.top && row < this.top + this.height) marks.set(row, [...marks.get(row) ?? [], { ...range, here: i === at }]);
      } });
    }
    return screen.map((line, y) => {
      const row = this.top + y - box.rect.y;
      if (y < box.rect.y || y >= box.rect.y + box.rect.height || row >= this.content.length || image(line)) return line;
      const here = row === cursor, cells = this.cells(row);
      if (!here && !cells && !marks.has(row)) return line;
      line = truncateToWidth(line, width, "", true);
      if (here && !this.mode) {
        // One background from edge to edge, whatever the row has of its own.
        line = fill(focused ? "line" : "base", line.replace(/\x1b\[48;(?:2;\d+;\d+;\d+|5;\d+)m/g, ""), width);
        line = ink(line, 0, 1, () => focused ? EDGE + "█" : fill("base", fg("muted", "▌"), 1));
      }
      if (cells) line = ink(line, ...cells, chosen);
      for (const { from, to, here } of marks.get(row) ?? []) {
        line = ink(line, from, to, text => fill("found", here ? theme.underline(fg("text", text)) : fg("text", text), to - from));
      }
      if (here) line = ink(line, cell, cell + size, text => focused ? fill("mauve", CRUST + text, size) : fill("surface", fg("text", text), size));
      return line;
    });
  }
}
