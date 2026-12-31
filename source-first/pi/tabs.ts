/** A task's editor stays put. Only its live Pi process changes when switching tabs. */
import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { badge, binding, clean, fill, surfaces, type Color, type View } from "./modal.ts";
import type { LeadState } from "./activity.ts";
import { TabHost, type Tab } from "./tab-host.ts";

const states: Record<string, [Color, string]> = {
  idle: ["muted", "○ idle"], working: ["syntaxType", "◐ working"], waiting: ["warning", "? needs you"],
  done: ["toolTitle", "● done"], error: ["error", "⊗ error"], stopped: ["muted", "■ stopped"],
  exited: ["warning", "■ exited"], unknown: ["muted", "? unknown"],
};
function mood(tab: Tab, activity = tab.activity): [Color, string] {
  if (tab.state === "exited") return states.exited;
  if (tab.children && activity !== "waiting" && activity !== "error") return ["syntaxType", `◐ ${tab.children} active`];
  return states[activity ?? "unknown"] ?? states.unknown;
}
function losses(tab: Tab) {
  return [tab.draft && "unsent draft", tab.staged && `${tab.staged} staged item${tab.staged === 1 ? "" : "s"}`].filter(Boolean).join(" and ");
}
type Saved = { path: string; id: string; title: string; when: string };
type Dialog = { kind: "list" } | { kind: "rename"; id: string; name: string } |
  { kind: "close"; id: string; stamp: string; shown?: boolean } | { kind: "resume"; saved?: Saved[] };

export class Tabs {
  private host: TabHost;
  private dialog?: Dialog;
  private selected = 0;
  private busy = false;
  private disposed = false;
  private hits: { start: number; end: number; run: () => void }[] = [];
  constructor(private ctx: ExtensionContext, private redraw: () => void, private location: () => string) {
    this.host = new TabHost(ctx, redraw);
  }
  get open() { return !!this.dialog; }
  get blocked() { return this.open || this.busy; }
  refresh() { this.host.refresh(); }
  get name() { return this.host.localName; }
  get paired() { return this.host.paired; }
  update(draft: boolean, staged: number) {
    this.host.setDraft(draft);
    this.host.setStaged(staged);
  }
  hide() { this.dialog = undefined; this.redraw(); }
  alreadyOpen(path?: string) {
    if (!path) return false;
    this.host.refresh();
    const { localId, tabs } = this.host.snapshot();
    return tabs.some(tab => tab.id !== localId && tab.sessionFile === path);
  }
  dispose(quitting: boolean) {
    this.disposed = true;
    this.dialog = undefined;
    if (quitting) this.host.prepareQuit();
    this.host.dispose();
  }
  private warn(message: string) { if (!this.disposed) this.ctx.ui.notify(clean(message), "warning"); }
  private action(fn: () => Promise<void>) {
    if (this.busy || this.disposed) return;
    this.busy = true;
    this.hide();
    void fn().catch(e => this.warn(e.message ?? "Pi tab unavailable")).finally(() => {
      this.busy = false;
      if (!this.disposed) this.redraw();
    });
  }
  show() {
    if (this.busy || this.disposed) return;
    this.host.refresh();
    const { localId, currentId, available, tabs } = this.host.snapshot();
    if (!available || !localId || localId !== currentId) return this.warn("Pi tabs need a paired task and updated Source First tmux config.");
    this.selected = Math.max(0, tabs.findIndex(t => t.id === localId));
    this.dialog = { kind: "list" };
    this.redraw();
  }
  private switchTo(tab?: Tab) {
    if (!tab) return;
    if (tab.id === this.host.snapshot().localId) return this.hide();
    this.action(() => this.host.switchTo(tab.id));
  }
  private resume() {
    const dialog: Dialog = { kind: "resume" };
    this.selected = 0;
    this.dialog = dialog;
    this.redraw();
    const { cwd, sessionManager } = this.ctx;
    void SessionManager.list(cwd, sessionManager.getSessionDir()).then(sessions => {
      if (this.dialog !== dialog) return;
      dialog.saved = sessions.filter(s => s.cwd === cwd && !this.host.list().some(t => t.sessionId === s.id || t.sessionFile === s.path))
        .map(s => ({ path: s.path, id: s.id, title: clean((s.name && s.name !== process.env.SOURCE_FIRST_LEAD ? s.name : s.firstMessage) || "Untitled"),
          when: s.modified.toLocaleDateString() + " · " + s.id.slice(-8) }));
      this.redraw();
    }, () => { if (this.dialog === dialog) { this.show(); this.warn("Could not read this task’s saved chats."); } });
  }
  private confirm(tab: Tab) {
    if (this.host.list().length === 1) { this.hide(); return this.warn("Last Pi tab. Exit Pi to close its pane."); }
    this.dialog = { kind: "close", id: tab.id, stamp: JSON.stringify(tab) };
    this.redraw();
  }
  input(data: string) {
    const dialog = this.dialog;
    if (!dialog) return this.busy;
    const key = decodePrintableKey(data) ?? data;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.hide();
    } else if (dialog.kind === "close") {
      if (matchesKey(data, "enter") || key === "n") this.hide();
      else if (key === "y" && !dialog.shown) { this.hide(); this.warn("Make the pane larger to review the full warning before closing."); }
      else if (key === "y") {
        this.host.refresh();
        const tab = this.host.list().find(t => t.id === dialog.id);
        if (!tab || JSON.stringify(tab) !== dialog.stamp) {
          this.hide(); this.warn("The tab changed. Check before closing it.");
        } else this.action(() => this.host.close(tab.id, tab));
      }
    } else if (dialog.kind === "rename") {
      if (matchesKey(data, "enter") && dialog.name.trim()) this.action(() => this.host.rename(dialog.id, dialog.name.trim()));
      else if (matchesKey(data, "backspace")) dialog.name = Array.from(dialog.name).slice(0, -1).join("");
      else if (matchesKey(data, "ctrl+u")) dialog.name = "";
      else if (/^[\p{L}\p{N}._-]$/u.test(key) && visibleWidth(dialog.name + key) <= 24) dialog.name += key;
    } else {
      const tabs = this.host.list();
      const count = dialog.kind === "list" ? tabs.length : dialog.saved?.length ?? 0;
      if (matchesKey(data, "up") || key === "k") this.selected = Math.max(0, this.selected - 1);
      else if (matchesKey(data, "down") || key === "j") this.selected = Math.max(0, Math.min(count - 1, this.selected + 1));
      else if (dialog.kind === "resume") {
        const saved = dialog.saved?.[this.selected];
        if (matchesKey(data, "enter") && saved) this.action(() => this.host.openSession(saved.path, saved.id));
      } else {
        const item = tabs[this.selected];
        const current = tabs.findIndex(t => t.id === this.host.snapshot().currentId);
        if (key === "o") this.action(() => this.host.newTab());
        else if (key === "r") this.resume();
        else if (key === "n" || key === "p") this.switchTo(tabs[(current + (key === "n" ? 1 : -1) + count) % count]);
        else if (/^[1-9]$/.test(key)) this.switchTo(tabs[Number(key) - 1]);
        else if (matchesKey(data, "enter")) this.switchTo(item);
        else if (item && key === "x") this.confirm(item);
        else if (item && key === "e") this.dialog = { kind: "rename", id: item.id, name: "" };
      }
    }
    this.redraw();
    return true;
  }
  view(): View | undefined {
    const d = this.dialog;
    if (!d) return;
    const theme = this.ctx.ui.theme;
    const bind = (hint: string) => binding(theme, hint);
    const common = { about: this.location(), leave: "Esc cancel", hint: "" };
    if (d.kind === "resume") return { ...common, title: "Resume chat", keys: [bind("↑ ↓ move"), bind("Enter open")],
      rows: d.saved?.map(s => ({ title: s.title, status: s.when })) ?? [], selected: this.selected,
      empty: d.saved ? "No other saved chats in this task." : "Reading saved chats…",
      pick: index => { this.selected = index; this.input("\r"); } };
    if (d.kind === "rename") return { ...common, title: "Rename tab", keys: [bind("Enter rename")],
      head: [theme.fg("accent", "› ") + (d.name ? theme.fg("text", d.name) : theme.fg("muted", "New tab name…"))],
      rows: [], empty: "Letters, numbers, dots, underscores and hyphens." };
    if (d.kind === "close") {
      const tab = this.host.list().find(t => t.id === d.id);
      if (!tab || JSON.stringify(tab) !== d.stamp) { d.shown = false; return { ...common, title: "Tab changed", keys: [], rows: [], empty: "Press Esc and try again." }; }
      const lost = losses(tab);
      const children = tab.children === undefined ? " Child activity unknown." : tab.children ? ` ${tab.children} active; child jobs may continue.` : "";
      const warning = `Close pi:${tab.name}?` + (tab.state === "exited" ? "" : ` Stops Pi (${states[tab.activity ?? "unknown"][1]}).`) +
        (!lost ? "" : tab.state === "exited" ? ` Lost: ${lost}.` : ` Kept with the chat: ${lost}.`) + children;
      return { ...common, title: "Close tab", keys: [bind("y close")],
        foot: "Saved messages remain available. Esc cancels.",
        visibleText: all => { d.shown = all; },
        text: width => wrapTextWithAnsi(theme.fg("warning", warning), width) };
    }
    return { ...common, title: "Pi tabs", leave: "Esc back", selected: this.selected,
      head: [theme.fg("muted", "Tabs share this checkout. Use a separate task for isolated edits.")],
      rows: this.host.list().map((tab, i) => {
        const [color, state] = mood(tab);
        const extra = [tab.draft && "draft", tab.staged && tab.staged + " staged"].filter(Boolean).join(" · ");
        return { title: `${i + 1}  ${tab.name}${tab.state === "visible" ? "  · current" : ""}`, color, status: state + (extra ? " · " + extra : "") };
      }), pick: index => this.switchTo(this.host.list()[index]),
      foot: "o Open new tab   n Next   p Previous\nr Resume chat    e Rename   x Close…",
      keys: [bind("1–9 jump"), bind("↑ ↓ move"), bind("Enter switch")] };
  }
  click(x: number) { this.hits.find(h => h.start <= x && x < h.end)?.run(); }
  // Tighten the gap between name and state before hiding entire tabs.
  private layout(width: number) {
    const tabs = this.host.list();
    const needed = 19 + tabs.reduce((sum, tab, i) =>
      sum + 1 + Math.min(27, visibleWidth(` ${i + 1} ${tab.name}  ${mood(tab)[1]}${tab.draft || tab.staged ? " •" : ""} `)), 0);
    return { compact: tabs.length > 1 && needed - tabs.length > width, gap: needed > width ? " " : "  " };
  }
  overflow(width: number) {
    if (!this.layout(width).compact) return;
    const { tabs, localId } = this.host.snapshot();
    const others = tabs.filter(tab => tab.id !== localId);
    const drafts = others.filter(tab => tab.draft || tab.staged).length;
    const t = this.ctx.ui.theme;
    const alert = ["waiting", "error"].find(state => others.some(tab => tab.activity === state && tab.state !== "exited"));
    const facts = [t.fg("muted", ` ${others.length} hidden`)];
    if (alert) facts.push(t.fg(states[alert][0], states[alert][1]));
    if (drafts) facts.push(t.fg("warning", drafts + (drafts === 1 ? " draft" : " drafts")));
    const info = facts.join(" · ");
    const where = this.location();
    return truncateToWidth(info + (visibleWidth(info + where) + 4 <= width ? t.fg("mdLink", "   " + where) : ""), width, "…");
  }
  title(width: number, focused: boolean, activity: LeadState) {
    this.hits = [];
    const { tabs, localId } = this.host.snapshot();
    if (tabs.length < 2 || !localId) return;
    const t = this.ctx.ui.theme;
    const { compact, gap } = this.layout(width);
    const label = (tab: Tab, i: number, max: number) => {
      const on = tab.id === localId;
      const [color, state] = mood(tab, on ? activity : tab.activity);
      const dot = tab.draft || tab.staged ? t.fg("warning", " •") : "";
      const status = max >= 18 ? state : state.split(" ")[0];
      const name = truncateToWidth(`${i + 1} ${tab.name}`, Math.max(1, max - visibleWidth(status + dot) - 4), "…");
      const title = on ? t.bold(t.fg("text", name)) : t.fg("muted", name);
      const value = ` ${title}${gap}${t.fg(color, status)}${dot} `;
      const line = fill(on ? "panel" : "base", value, visibleWidth(value));
      return on ? `\x1b[4m\x1b[58:2::${surfaces.edge.replaceAll(";", ":")}m${line}\x1b[24m\x1b[59m` : line;
    };
    let line = badge(t, "π", focused) + " ";
    const add = (value: string, run: () => void) => {
      const start = visibleWidth(line);
      line += value;
      this.hits.push({ start, end: visibleWidth(line), run });
    };
    const current = tabs.findIndex(tab => tab.id === localId);
    if (current < 0) return;
    if (compact) {
      const alert = tabs.find(tab => tab.id !== localId && ["waiting", "error"].includes(tab.activity ?? ""));
      const notice = alert ? t.fg("warning", " !") : "";
      add(label(tabs[current], current, width - 21), () => this.show());
      line += notice;
    } else tabs.forEach((tab, i) => { add(label(tab, i, 27), () => this.switchTo(tab)); line += " "; });
    const menu = compact ? `${tabs.length} tabs` : "Tabs ▾";
    line += " ".repeat(Math.max(0, width - visibleWidth(line) - menu.length - 9));
    add(t.bold(t.fg("accent", "+ New")), () => this.action(() => this.host.newTab()));
    line += "   ";
    add(t.fg("muted", menu), () => this.show());
    return truncateToWidth(line, width, "", true);
  }
}
