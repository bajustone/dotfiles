/** Loaded explicitly for the Source First lead. No settings writes or tool toggles. */
import { BashExecutionComponent, CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AutocompleteItem, decodePrintableKey, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ModalEditor } from "../package/index.ts";
import { pasteNewest } from "./clipboard.ts";
import { listen, Tray } from "./context.ts";
import { Agents, observe } from "./agents.ts";
import { mentioned, named, Places, show, visit } from "./places.ts";
import { Effort, Engine, Tools } from "./engine.ts";
import { badge, binding, clean as cleanRow, EDGES, fill, Popup, recipient, route, sides, surfaces, type View } from "./modal.ts";
import { look, wrap } from "./look.ts";
import { Tabs } from "./tabs.ts";
import { Turns } from "./turns.ts";
import { Reader } from "./reader.ts";
import { bring, keep } from "./keep.ts";
import { watch } from "./watch.ts";
import { progress } from "./progress.ts";
import { proposal } from "./proposal.ts";
import { Interview, interview } from "./interview.ts";
import { follow } from "./worked.ts";
import { execFile } from "node:child_process";
import { join } from "node:path";

// What the prompt needs from Pi 1.12 and pi-vim 0.16 beyond their public types.
type Host = {
  submitValue(): void;
  getModeLabel(): string;
  isRepeatRecordingInProgress?(): boolean;
  autocompleteState: string | null;
  autocompletePrefix: string;
  autocompleteList?: {
    selectedIndex: number; filteredItems: AutocompleteItem[];
    render(width: number): string[]; setSelectedIndex(index: number): void;
  };
  getVisualLayout?(width: number): { rows: unknown[] };
  buildVisualLineMap?(width: number): unknown[];
};
type Footer = {
  rows: number; branch: () => string | null;
  /** The mode and what the keys do now. Empty while a dialog of Pi's own has them. */
  status: (width: number) => string;
};
type Head = ReturnType<ReturnType<typeof look>>;

/** The end of the hints gives way first, but never the last one: it leads out, or to all the others. */
function hints(theme: ExtensionContext["ui"]["theme"], keys: string[], room: number, gap = "   ") {
  const some = [...keys];
  while (some.length > 1 && visibleWidth(some.join(gap)) > room) some.splice(Math.max(1, some.length - 2), 1);
  const text = some.map(key => {
    const [pair] = /^(\[\[ \]\]|n N|v V)(?= )/.exec(key) ?? [];
    return pair ? theme.fg("text", pair) + theme.fg("muted", key.slice(pair.length)) : binding(theme, key);
  }).join(gap);
  return visibleWidth(text) <= room ? text : "";
}

// The editor keeps the focus and every key while a pop-up is open; the pop-up only
// draws. Pi's own custom dialogs restore saved text on close, which would overwrite
// concurrent edits and reset undo.
function protectDraft(editor: ModalEditor, ctx: ExtensionContext, tray: Tray, agents: Agents, places: Places, tools: Tools,
                      effort: Effort, asked: Interview, footer: Footer, head: () => Head, tabs: Tabs,
                      tui: ConstructorParameters<typeof ModalEditor>[0],
                      kb: ConstructorParameters<typeof ModalEditor>[2]) {
  // Pi 1.11–1.12 have no public pre-submit hook. Gate the TUI method that
  // expands paste markers and clears undo; only the explicit send key bypasses review.
  const host = editor as unknown as Host;
  if (typeof host.submitValue !== "function" || typeof host.getModeLabel !== "function") return false;
  // pi-vim paints Visual mode and moves by screen line with a map Pi 1.12 renamed.
  if (!host.buildVisualLineMap && host.getVisualLayout) host.buildVisualLineMap = width => host.getVisualLayout!(width).rows;
  const submit = host.submitValue.bind(editor);
  const render = editor.render.bind(editor);
  const handle = editor.handleInput.bind(editor);
  const click = editor.handleMouse?.bind(editor);
  // Sending trims whitespace. Don't advertise a draft or preview for a
  // stray space or newline, but leave the editor text and cursor untouched.
  const hasDraft = () => tray.count > 0 || !!editor.getText().trim();
  const header = head();
  if (header) {
    header.prompted = () => editor.focused;
    header.tabs = {
      title: (width, focused) => tabs.title(width, focused, agents.status),
      overflow: width => tabs.overflow(width),
      focus: () => tabs.refresh(),
      click: x => { if (editor.focused && !inspected() && !editor.isShowingAutocomplete()) tabs.click(x); },
      blur: () => { typed = undefined; if (tabs.open) tabs.hide(); },
    };
  }
  const snapshot = () => ({
    location: head()?.where() || footer.branch(),
    lead: route(ctx).lead,
    text: tray.payload(editor.getExpandedText().trim()),
    branch: tray.generation,
    id: ctx.sessionManager.getSessionId(),
    name: ctx.sessionManager.getSessionName() || ctx.cwd,
    model: ctx.model?.provider + "/" + ctx.model?.id,
    effort: ctx.thinkingLevel,
    idle: ctx.isIdle(),
  });
  let preview: {
    draft: ReturnType<typeof snapshot>; follow: boolean; scroll: { offset: number };
    width?: number; lines?: string[];
  } | undefined;
  const closeCompletion = () => CustomEditor.prototype.handleInput.call(editor, "\x1b");
  function prepareSend() {
    tabs.refresh();
    head()?.refresh();
    if (tray.count && /^[!/]/.test(editor.getExpandedText().trimStart())) {
      ctx.ui.notify("Remove staged context with F6 before a slash or shell command.", "warning");
      return;
    }
    const draft = snapshot();
    if (!draft.text) return;
    if (editor.isShowingAutocomplete()) closeCompletion();
    return draft;
  }
  function review(follow: boolean) {
    const draft = prepareSend();
    if (draft) preview = { draft, follow, scroll: { offset: 0 } };
    tui.requestRender();
  }
  host.submitValue = () => review(false);

  function confirm(payload: string, follow: boolean) {
    const next = editor.actionHandlers.get("app.message.followUp");
    const send = editor.onSubmit;
    if (!send || (follow && !next)) {
      ctx.ui.notify("Pi is not ready to submit.", "warning");
      return;
    }
    // A message that steers reaches Pi only after the question has returned.
    if (!follow) queueMicrotask(() => asked.interrupted());
    if (!tray.count) return follow ? next!() : submit();

    // Pi reads follow-ups synchronously via getExpandedText; submitValue
    // synchronously calls onSubmit after clearing undo. Replace only that read
    // or callback, never setText(payload): it rewrites tabs and paste markers.
    const read = editor.getExpandedText;
    let consumed = false;
    try {
      if (follow) {
        editor.getExpandedText = () => {
          editor.getExpandedText = read;
          consumed = true;
          return payload;
        };
        next!();
      } else {
        editor.onSubmit = () => {
          editor.onSubmit = send;
          consumed = true;
          return send.call(editor, payload);
        };
        submit();
      }
    } finally {
      editor.onSubmit = send;
      editor.getExpandedText = read;
      if (consumed) tray.clear();
    }
  }
  const clean = (s: string) => s.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));

  function previewed({ draft, follow, scroll }: NonNullable<typeof preview>): View {
    const { theme } = ctx.ui;
    const fg = theme.fg.bind(theme);
    const { project, lead } = route(ctx);
    const [label, effect] = draft.text.startsWith("/") ? ["Slash input", "Pi reads this as a command, template or skill."]
      : draft.text.startsWith("!") && (draft.idle || !follow) ? ["Shell", "Runs in your shell, in this checkout."]
      : draft.idle ? ["Send", "Starts a turn."]
      : follow ? ["Follow-up", "Waits until the current run ends."] : ["Steer", "Redirects the current run."];
    return {
      title: "Preview", about: project + " / " + lead, brief: lead,
      head: [fg("muted", [ctx.model ? draft.model.slice(draft.model.indexOf("/") + 1) : "no model", draft.effort, draft.location].filter(Boolean).map(s => cleanRow(String(s))).join(" · "))],
      text: width => {
        if (!preview) return [];
        if (!preview.lines || preview.width !== width) {
          preview.lines = wrapTextWithAnsi(clean(draft.text), width);
          preview.width = width;
        }
        return preview.lines;
      },
      scroll,
      foot: effect + " Session " + draft.id.slice(-8) + ".",
      hint: fg("muted", label + " → ") + theme.bold(fg("toolTitle", lead)),
      keys: [badge(theme, "Ctrl-Y send")], leave: "Esc edit",
    };
  }

  // Pi's completion stays the engine and the draft stays the filter; only its list is drawn here.
  function completion(): View | undefined {
    const list = host.autocompleteList;
    if (!list || !editor.isShowingAutocomplete()) return;
    const { theme } = ctx.ui;
    const { line, col } = editor.getCursor();
    const before = (editor.getLines()[line] ?? "").slice(0, col).trimStart();
    const command = before.match(/^\/(\S*)( ?)/);
    const prefix = host.autocompletePrefix;
    const kind = command && !command[2] && host.autocompleteState !== "force" ? "commands"
      : command && !/^["@]/.test(prefix) && host.autocompleteState !== "force" ? command[1] : "paths";
    return {
      title: kind === "commands" ? "Commands" : kind === "paths" ? "Paths" : "Values", about: /^(commands|paths)$/.test(kind) ? "" : "/" + cleanRow(kind),
      query: { text: cleanRow(kind === "commands" ? before : prefix), ghost: "Keep typing…" },
      rows: list.filteredItems.map(item => ({
        // Two files can share a name, so keep the path and clip from the left.
        path: kind === "paths",
        title: (kind === "commands" ? "/" : "") + (kind === "paths" && item.description || item.label || item.value),
        detail: kind === "paths" ? undefined : item.description,
      })),
      selected: list.selectedIndex,
      pick: index => { list.setSelectedIndex(index); editor.handleInput("\t"); },
      hint: theme.fg("muted", kind === "paths" ? "Path only · no file contents" : "Completing does not run the command"),
      keys: [binding(theme, "↑ ↓ move"), binding(theme, "Enter choose")],
    };
  }

  const inspected = () => tabs.open ? tabs.view() : preview ? previewed(preview) : agents.open ? agents.view() : places.open ? places.view()
    : tray.open ? tray.view(ctx) : tools.open ? tools.view() : effort.open ? effort.view() : undefined;
  let height = 0;
  const popup = new Popup(tui, () => ctx.ui.theme, () => inspected() ?? completion(), {
    get focused() { return editor.focused; },
    dock: () => height + footer.rows,
    press: key => editor.handleInput(key),
  });

  // Pi blurs the editor when it shows its own dialog. Close ours, so neither hides the
  // other. Pi also blurs and focuses in one go, hence the wait.
  let focused = editor.focused;
  Object.defineProperty(editor, "focused", {
    get: () => focused,
    set(value: boolean) {
      focused = value;
      if (!value) queueMicrotask(() => {
        if (focused) return;
        preview = undefined;
        typed = undefined;
        if (tabs.open) tabs.hide();
        tray.open = agents.open = places.open = false;
        tools.hide();
        effort.hide();
        popup.sync();
      });
    },
  });

  const lost = (problem?: string) => { if (problem) ctx.ui.notify("Neovim: " + cleanRow(problem).slice(0, 160), "warning"); };
  // It reads the conversation; the editor keeps the focus, the draft and its undo.
  const reader = new Reader(ctx, tui, {
    ready: () => editor.focused && !inspected(),
    focused: () => head()?.focused !== false,
    insert: () => handle("i"),
    keep: text => editor.setRegister(text),
    results: query => tools.show(query),
    visit: (text, at) => {
      const place = named(ctx, text, at);
      if (place) show(place, lost);
      else ctx.ui.notify("No file of this checkout is named here.", "warning");
    },
  });

  // Page keys move in the open pop-up or with the cursor in the conversation, not behind them.
  Object.defineProperty(editor, "capturesViewportInput", { get: () => !!inspected() || editor.isShowingAutocomplete() || reader.open });

  // F9 is only offered when a reply names code. Looking reads files, so once per answer.
  let looked: { leaf: string | null; found: boolean } | undefined;
  const codeNamed = () => {
    const leaf = ctx.sessionManager.getLeafId();
    if (looked?.leaf !== leaf && ctx.isIdle()) looked = { leaf, found: mentioned(ctx).length > 0 };
    return !!looked?.found;
  };

  // Space starts the same keys as in Neovim, wherever it would do nothing else: in Normal mode, unless it is
  // what a command such as f or r waits for.
  const chords: Record<string, { says: string; go: () => void; deep?: true }> = {
    t: { says: "tabs", go: () => { tabs.update(!!editor.getText().trim(), tray.count); tabs.show(); } },
    c: { says: "chat", go: () => reader.open ? reader.leave() : reader.enter() },
    gd: { says: "changes", go: () => visit(pair => `v:lua.SourceFirstShow('${pair}')`, lost) },
    gw: { says: "worktrees", deep: true, go: () => visit(pair => `v:lua.SourceFirstShow('${pair}','worktrees')`, lost) },
    pq: { says: "question", deep: true, go: () => {
      if (reader.open) reader.leave();
      if (!asked.enter()) ctx.ui.notify("Pi asks nothing now.", "info");
    } },
    ph: { says: "history", go: () => {
      if (!process.env.TMUX) return ctx.ui.notify("The activity timeline is available in a Source First workspace.", "info");
      execFile("tmux", ["sf-history"], { timeout: 1000 }, error => {
        if (error) ctx.ui.notify("Could not open the activity timeline. Try Ctrl-S y.", "warning");
      });
    } },
    m: { says: "model", go: () => {
      const select = editor.actionHandlers.get("app.model.select");
      if (select) select();
      else ctx.ui.notify("Model picker unavailable. Try /model.", "warning");
    } },
    r: { says: "effort", go: () => effort.show() },
    "?": { says: "keys", go: () => {
      if (!process.env.TMUX) return ctx.ui.notify("The key guide is available in a Source First workspace.", "info");
      execFile("tmux", ["sf-keys"], { timeout: 1000 }, error => {
        if (error) ctx.ui.notify("Could not open the Source First key guide. Try Ctrl-S ?.", "warning");
      });
    } },
  };
  let typed: string | undefined;
  const waiting = () => reader.open ? reader.waiting : asked.active ? asked.writes
    : editor.getMode() !== "normal" || host.getModeLabel().startsWith(" EX") || !!host.isRepeatRecordingInProgress?.();
  function chord(data: string) {
    if (typed === undefined) {
      if (data !== " " || waiting()) return false;
      typed = "";
    } else {
      const now = typed + (decodePrintableKey(data) ?? data);
      typed = !chords[now] && Object.keys(chords).some(keys => keys.startsWith(now)) ? now : undefined;
      chords[now]?.go();
    }
    tui.requestRender();
    return true;
  }

  /** The keys that do something now, the most useful first. The last one always stays. */
  function keysNow(label: string) {
    const working = !ctx.isIdle();
    const stop = working ? ["F8 stop"] : [];
    const code = codeNamed() ? ["F9 open code"] : [];
    if (asked.waiting && !hasDraft() && !editor.isShowingAutocomplete()) return ["Enter open", ...stop, label.startsWith("INSERT") ? "Esc normal" : "i insert"];
    if (label.startsWith("INSERT")) {
      if (editor.isShowingAutocomplete()) return ["Enter choose", working ? "Ctrl-Y steer now" : "Ctrl-Y send now", "Esc close list"];
      return [...stop, ...(working ? ["Ctrl-Y steer", "Alt-Enter follow up"] : ["Ctrl-Y send", "Shift-Enter preview"]),
        ...(tray.count ? ["F6 staged", "Enter new line"] : []), ...(ctx.ui.getToolsExpanded() ? ["Ctrl-O collapse all"] : []),
        ...(agents.total ? ["F7 agents"] : []), ...code, "Esc normal"];
    }
    if (label.startsWith("EX")) return ["Enter run", "Esc cancel"];
    if (label.startsWith("V")) return ["y copy", "d cut", "Esc normal"];
    return hasDraft() ? [...stop, "Enter preview", "i insert", "Space t tabs", "Space c chat", ...code, "Space ? keys"]
      : [...stop, "Space gd changes", ...code, "Space c chat", "Space t tabs", "i insert", "Space ? keys"];
  }

  footer.status = width => {
    if (!editor.focused) {
      const facts = brief(width - 1);
      return facts ? sides("", facts + " ", width) : "";
    }
    const { theme } = ctx.ui;
    const reading = reader.open ? reader.status() : undefined;
    const mine = asked.active && !reading;
    const label = mine ? asked.label : host.getModeLabel().trim();
    const lit = head()?.focused !== false && !inspected();
    const mode = reading ? "CHAT" : label.startsWith("EX") ? label.replace(/^EX/, "COMMAND") : label;
    // White: the keys are text. Violet: they are commands.
    const typing = !reading && /^(INSERT|EX)/.test(label);
    const name = truncateToWidth(" " + mode + " ", width, "…");
    const tag = !lit ? badge(theme, mode, false)
      : typing ? fill("text", "\x1b[38;2;17;17;27m" + theme.bold(name) + "\x1b[39m", visibleWidth(name)) : badge(theme, mode);
    if (!lit) return sides(tag, brief(width - visibleWidth(tag) - 3) + " ", width);
    if (typed !== undefined) {
      const left = tag + "  " + theme.fg("accent", "Space" + (typed && " " + typed) + "…") + " ";
      const next = Object.entries(chords).filter(([keys, { deep }]) => keys.startsWith(typed!) && (typed || !deep) && (keys !== "pq" || asked.waiting)).map(([keys, { says }]) => keys + " " + says);
      const where = brief(width - visibleWidth(left) - 12);
      const room = width - visibleWidth(left) - (where ? visibleWidth(where) + 1 : 0);
      return sides(left + hints(theme, next, room, visibleWidth(next.join("  ")) <= room ? "  " : " "), where, width);
    }
    const news = reader.news ? theme.fg("syntaxType", "↓ New below") + theme.fg("muted", " G") : "";
    const left = tag + (reading?.says ? "  " + reading.says : "");
    const right = brief(width - visibleWidth(tag) - (width < 56 ? 4 : 25)) || [news, reading?.right].filter(Boolean).join("   ");
    const keys = mine ? asked.keys() : reading ? [...(ctx.isIdle() ? [] : ["F8 stop"]), ...(reader.news && !reading.right ? ["G newest"] : []), ...reading.keys] : keysNow(label);
    return sides(left + "  " + hints(theme, keys, width - visibleWidth(left) - 2 - (right ? visibleWidth(right) + 4 : 0)), right && right + " ", width);
  };
  /** In regular mode or a short pane, keep the checkout in the footer. */
  function brief(room: number) {
    const now = head();
    return now && !now.shown ? now.brief(room) : "";
  }

  let boxTop = 0;
  editor.render = total => {
    // One cell of air on each side, like Pi's own messages, and one more inside the box.
    const air = total >= 44 ? 1 : 0;
    const width = total - 2 * air;
    const { theme } = ctx.ui;
    const fg = theme.fg.bind(theme);
    const { rows } = tui.terminal;
    tabs.update(!!editor.getText().trim(), tray.count);
    const list = host.autocompleteList;
    if (list) list.render = () => [];
    const inner = Math.max(1, width - 2 - 2 * air);
    const [above, ...text] = render(inner);
    const below = text.pop() ?? "";
    const roomy = rows >= 18;
    const out: string[] = [];
    const now = head();
    const draft = hasDraft();
    // In a short pane the question takes the place of the prompt while it has your keys, and also where it would not fit above it.
    let alone = asked.active && rows < 24;
    const ask = () => {
      const lower = (alone ? 0 : roomy ? (rows >= 24 ? 7 : 5) : 3) + 2 + footer.rows;
      const room = Math.max(1, rows - lower - (rows >= 24 && !alone ? 4 : 1));
      return { room, panel: asked.render(width, rows, room, now?.focused !== false && !inspected(), draft) };
    };
    let { panel, room } = ask();
    if (!alone && asked.active && panel.length > room) {
      alone = true;
      panel = ask().panel;
    }
    out.push(...panel);
    // While Pi waits for you, nothing runs.
    const doing = rows >= 14 && !asked.holds ? now?.activity(width, agents.total) : undefined;
    if (doing) out.push(doing, ...(roomy ? [""] : []));
    out.push(...now?.info(width) ?? []);
    if (alone) {
      if (draft) out.push(fill("base", fg("muted", " Draft · not sent   ") + fg("text", cleanRow(editor.getText())), width));
      height = out.length;
      popup.sync();
      return air ? out.map(line => " " + line + " ") : out;
    }

    // It has a frame only while typing lands in it.
    const lit = head()?.focused !== false;
    const open = !!inspected();
    const blind = open || !editor.focused || reader.open || asked.active;
    const framed = lit && !blind;
    const paper = lit ? "panel" : "base";
    const pad = " ".repeat(air);
    const outline = (edge: string) => `\x1b[38;2;${surfaces.edge}m${edge}\x1b[39m`;
    const row = (line: string) => {
      const [left, right] = framed ? EDGES.side.map(outline) : [" ", " "];
      return fill(paper, left + pad + truncateToWidth(line, inner, "…", true) + pad + right, width);
    };
    const rule = ([left, line, right]: readonly string[], drawn: string) => {
      const hidden = stripTerminalSequences(drawn).match(/[↑↓] \d+ more/)?.[0];
      const start = hidden ? line + " " + hidden + " " : "";
      const edge = left + start + line.repeat(Math.max(0, width - visibleWidth(start) - 2)) + right;
      return fill(paper, framed ? outline(edge) : fg("muted", hidden ? "   " + hidden : ""), width);
    };
    out.push(rule(EDGES.top, above ?? ""));
    const staged = tray.rows(ctx, inner, roomy ? 3 : 1);
    out.push(...staged.map(row));
    if (staged.length && roomy) out.push(row(""));

    const { lead } = route(ctx);
    if (!editor.getText() || (!lit && !hasDraft())) {
      const ghost = ["Ask " + lead + "…", "/ commands", "@ paths"];
      while (ghost.length > 1 && visibleWidth(ghost.join("   ")) > inner) ghost.pop();
      const said = ghost.join("   ");
      // The first space is the cell under the cursor.
      text[0] = fg("muted", lit
        ? text[0].replace(" ", said[0]).trimEnd() + truncateToWidth(said.slice(1), inner - 1, "…", true)
        : truncateToWidth(said, inner, "…"));
    }
    // Without the keys no cursor may suggest that typing lands here.
    const lines = reader.open ? text.map(line => fg("muted", stripTerminalSequences(line)))
      : blind ? text.map(line => line.replace(/\x1b_pi:[^\x07]*\x07/g, "")) : text;
    while (lines.length < (rows >= 24 ? 3 : 1)) lines.push("");
    boxTop = out.length - 1;
    out.push(...lines.map(row));
    if (roomy) out.push(row(""));

    // Who gets it, that it is not sent, and that tools are held are never cut: they take more rows instead.
    const facts = [fg("muted", "To ") + theme.bold(fg("toolTitle", lead)), hasDraft() ? fg("muted", "Draft · not sent") : ""].filter(Boolean);
    out.push(...(visibleWidth(facts.join("   ")) <= inner ? [facts.join("   ")] : facts.flatMap(line => wrapTextWithAnsi(line, inner))).map(row));
    const children = agents.total;
    const remaining = children === undefined ? "children unknown" : children ? children + " still active" : "";
    const held = [agents.held ? "Lead tools held" : "", agents.held || agents.status === "stopped" ? remaining : ""].filter(Boolean).join(" · ");
    if (held) out.push(...wrapTextWithAnsi(fg("warning", "! " + held), inner).map(row));
    out.push(rule(EDGES.bottom, below));
    height = out.length;
    popup.sync();
    return air ? out.map(line => " " + line + " ") : out;
  };

  // Pi's editor works in its own rows and columns, inside the box.
  editor.handleMouse = event => {
    if (event.type === "click" && inspected()) return { handled: true };
    const left = event.width >= 44 ? 3 : 1;
    return click?.({ ...event, x: Math.max(0, event.x - left), y: event.y - boxTop, width: event.width - 2 * left });
  };

  editor.handleInput = data => {
    if (kb.matches(data, "app.interrupt")) {
      if (tabs.open) tabs.hide();
    } else if (tabs.input(data)) return;
    // In the agents list F8 could be meant for a child, so it does nothing there and
    // the bottom row says so. Everywhere else in our own drawing it stops the lead.
    if (!preview && !tray.open && !places.open && !tools.open && !effort.open && agents.input(data)) return;
    if (kb.matches(data, "app.interrupt")) {
      places.open = false;
      preview = undefined;
      tray.open = false;
      tools.hide();
      effort.hide();
      editor.onEscape?.();
      tui.requestRender();
      return;
    }
    if (preview) {
      if (matchesKey(data, "ctrl+y") && preview.lines) {
        const { draft, follow } = preview;
        preview = undefined;
        tabs.refresh();
        head()?.refresh();
        if (JSON.stringify(snapshot()) !== JSON.stringify(draft)) {
          ctx.ui.notify("Draft, recipient or run state changed. Preview again.", "warning");
        } else {
          confirm(draft.text, follow);
        }
      } else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        preview = undefined;
      } else if (data === "j" || matchesKey(data, "down")) preview.scroll.offset++;
      else if (data === "k" || matchesKey(data, "up")) preview.scroll.offset--;
      else if (matchesKey(data, "pageDown")) preview.scroll.offset += 5;
      else if (matchesKey(data, "pageUp")) preview.scroll.offset -= 5;
      tui.requestRender();
      return;
    }
    if (effort.input(data)) return;
    if (!preview && !tray.open && !tools.open && places.input(data)) return;
    if (tools.input(data)) return;
    if (tray.input(data)) {
      tui.requestRender();
      return;
    }
    if (asked.active && !reader.open) {
      if (chord(data)) return;
      if (asked.input(data)) return;
    }
    if (reader.open) {
      if (chord(data)) return;
      // What unfolds the conversation works here too, and so do other extensions' shortcuts.
      if (kb.matches(data, "app.tools.expand") || kb.matches(data, "app.thinking.toggle")) return handle(data);
      if (!reader.input(data)) editor.onExtensionShortcut?.(data);
      return;
    }
    if (editor.getMode() === "insert" && matchesKey(data, "ctrl+y")) {
      const draft = prepareSend();
      if (draft) confirm(draft.text, false);
      tui.requestRender();
      return;
    }
    // With nothing to send, Enter goes to the question. It cannot answer: nothing is chosen there.
    if (asked.waiting && !hasDraft() && matchesKey(data, "enter") && !editor.isShowingAutocomplete()) { asked.enter(); return; }
    if (kb.matches(data, "app.message.followUp")) return review(true);
    if (matchesKey(data, "shift+enter")) return review(false);
    if (editor.isShowingAutocomplete()) {
      if (matchesKey(data, "escape")) return closeCompletion();
      if (matchesKey(data, "enter")) return handle("\t");
    }
    if (editor.getMode() === "insert" && matchesKey(data, "enter")) return handle("\n");
    if (chord(data)) return;
    handle(data);
  };
  return () => !tabs.blocked && !preview && !agents.open && !places.open && !tools.open && !effort.open && editor.focused;
}

/** The last row under the pane, level with Neovim's own: the mode and its keys. Usage and cost stay in /session. */
function bottom(ctx: ExtensionContext, footer: Footer, tall: boolean, statuses: string[], width: number) {
  const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
  const status = footer.status(width);
  const out = status ? [fill("crust", status, width)] : [];
  // Other extensions report below it. Keep their words, not their colors. Neovim has its messages on the
  // same row, so while there is room it stays, and the two bars line up.
  const said = statuses.map(cleanRow).filter(Boolean).join(" · ");
  if (said || tall) out.push(fill("crust", fg("muted", truncateToWidth(" " + said, width, "…")), width));
  footer.rows = out.length;
  return out;
}

export default function sourceFirst(pi: ExtensionAPI) {
  const tray = new Tray();
  let stop: ReturnType<typeof listen>;
  let stow: (() => void) | undefined;
  let panel: Agents | undefined;
  let tools: Tools | undefined;
  let turns: Turns | undefined;
  let conversations: Tabs | undefined;
  let questions: Interview | undefined;
  // Not agent_start: background agents that report back start runs too, and those belong to what you asked before.
  pi.on("before_agent_start", async event => { if (event.messageType === "user") await turns?.mark(); });
  pi.on("agent_settled", () => { void turns?.compare(); });
  const worked = follow(pi, () => head()?.refresh());
  const head = look(pi, () => panel?.status ?? "idle", () => turns?.note ?? "", worked);
  observe(pi, () => panel);
  // Pi says when a ! command starts, but not when it ends. A reload must not cut it off.
  pi.on("user_bash", event => { panel?.shellStarted(event.command); });
  wrap(BashExecutionComponent, "shell.setComplete", (self, original, args) => {
    const drawn = original(...args);
    panel?.shellEnded(self.command);
    return drawn;
  });
  watch(pi);
  progress(pi, () => panel?.total);
  proposal(pi, () => questions?.open, () => questions?.reset(), () => !!questions?.enter());
  interview(pi, () => questions);
  // Only Source First's own Pi learns how to read these logs.
  pi.on("resources_discover", () => ({ skillPaths: [join(__dirname, "skills")] }));
  pi.on("session_before_switch", (event, ctx) => {
    if (event.reason === "resume" && conversations?.alreadyOpen(event.targetSessionFile)) {
      ctx.ui.notify("Already open in another Pi tab. Use Space t to switch.", "warning");
      return { cancel: true };
    }
  });
  pi.on("session_shutdown", async event => {
    if (event.reason === "quit" || event.reason === "reload") stow?.();
    stow = undefined;
    conversations?.dispose(event.reason === "quit");
    conversations = recipient.tab = undefined;
    panel?.close();
    turns?.close();
    questions?.close();
    panel = tools = turns = questions = undefined;
    await stop?.();
    stop = undefined;
    tray.clear();
  });
  pi.on("session_tree", (_event, ctx) => {
    if (tray.count) ctx.ui.notify("Branch changed; staged source cleared.", "warning");
    tray.clear();
  });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const conflict = ctx.ui.getEditorComponent() !== undefined;
    let available: (() => boolean) | undefined;
    let redraw = () => {};
    let editing: ModalEditor | undefined;
    const agents = new Agents(pi, ctx, () => redraw());
    panel = agents;
    const tabs = conversations = new Tabs(ctx, () => { head()?.refresh(); redraw(); }, () => head()?.where() ?? "checkout unknown");
    recipient.tab = () => tabs.name;
    const places = new Places(ctx, () => redraw());
    const inspector = tools = new Tools(pi, ctx, () => redraw());
    const engine = new Engine(pi, ctx);
    const effort = new Effort(engine, ctx, () => redraw());
    const asked = questions = new Interview(ctx, () => redraw(), (waiting, kept) => {
      agents.waiting = waiting;
      agents.asks = !!kept;
      agents.update();
    }, text => pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "followUp" }));
    const footer: Footer = { rows: 1, branch: () => null, status: () => "" };
    ctx.ui.setEditorComponent((tui, theme, kb) => {
      function block(reason: string) {
        ctx.ui.notify(reason + ". Prompt disabled; try SOURCE_FIRST_NATIVE_PI=1.", "error");
        const blocked = new CustomEditor(tui, theme, kb);
        blocked.handleInput = data => { if (matchesKey(data, "ctrl+d")) ctx.shutdown(); };
        blocked.render = width => [truncateToWidth("Prompt disabled · Ctrl-D exit", width)];
        return blocked;
      }
      if (conflict) return block("Another Pi prompt editor is active");
      const editor = new ModalEditor(tui, theme, kb, {
        selectionColorizer: (text) => ctx.ui.theme.bg("selectedBg", text),
      });
      editor.setNotifyFn((message) => ctx.ui.notify(message, "warning"));
      editor.setQuitFn(() => ctx.shutdown());
      editor.setClipboardMirrorPolicy("never");
      pasteNewest(editor);
      editor.setExCommandSettings({ piDispatch: false, copyInputToClipboard: false });
      if (!editor.preflightHost()) return block("Incompatible Vim host");
      const ready = protectDraft(editor, ctx, tray, agents, places, inspector, effort, asked, footer, head, tabs, tui, kb);
      if (!ready) return block("Incompatible Pi submit API");
      available = ready;
      editing = editor;
      redraw = () => tui.requestRender();

      // Change only this process. Pi rereads bindings *after* session_start on
      // /reload, so check again before routing each key, including the first Esc.
      const bindInterrupt = () => {
        const current = kb.getKeys("app.interrupt");
        if (current.length === 2 && current[0] === "ctrl+q" && current[1] === "f8") return;
        kb.setUserBindings({ ...kb.getUserBindings(), "app.interrupt": ["ctrl+q", "f8"] });
      };
      bindInterrupt();
      const input = editor.handleInput.bind(editor);
      editor.handleInput = data => { bindInterrupt(); input(data); };
      if (_event.reason === "reload") setImmediate(() => { bindInterrupt(); tui.requestRender(); });
      return editor;
    });

    if (available && editing && tabs.paired) {
      const id = ctx.sessionManager.getSessionId(), prompt = editing;
      if (_event.reason === "startup" || _event.reason === "reload") {
        const draft = bring(id, tray);
        if (draft && !prompt.getText()) prompt.setText(draft);
      }
      asked.restore();
      stow = () => keep(id, prompt.getExpandedText(), tray);
    }

    // The row above the prompt says what runs, so Pi's own spinner would repeat it.
    if (available) ctx.ui.setWorkingVisible(false);
    if (available) ctx.ui.setFooter((tui, _theme, data) => {
      footer.branch = () => data.getGitBranch();
      return { invalidate() {}, render: width => bottom(ctx, footer, tui.terminal.rows >= 24, [...data.getExtensionStatuses().values()], width) };
    });

    // CLI extensions start before the user's extensions. A later (including
    // async) replacement can otherwise silently restore Enter-to-send. Check
    // at dispatch, not just once at startup, and leave native popups alone
    // while the configured editor factory is still ours.
    const owner = ctx.ui.getEditorComponent();
    if (owner && available) {
      stop = listen(ctx, tray, () => owner === ctx.ui.getEditorComponent() && !!available?.(), redraw, agents,
        () => mentioned(ctx), engine);
      if (stop) turns = new Turns(ctx, redraw);
    }
    let warned = false;
    ctx.ui.onTerminalInput(data => {
      if (owner && ctx.ui.getEditorComponent() === owner) return;
      if (!warned) {
        warned = true;
        ctx.ui.notify("Another extension replaced the editor. Prompt disabled · Ctrl-D exit", "error");
      }
      if (matchesKey(data, "ctrl+d")) ctx.shutdown();
      if (matchesKey(data, "f8") || matchesKey(data, "ctrl+q")) ctx.abort();
      return { consume: true };
    });
  });

  pi.registerCommand("toolbox", {
    description: "Inspect recorded tool calls and the tool list; optional filter",
    handler: async args => tools?.show(args),
  });
  pi.registerShortcut("ctrl+alt+t", {
    description: "Inspect tools without replacing the draft",
    handler: () => tools?.show(),
  });
}
