/** Loaded explicitly for the Source First lead. No settings writes or tool toggles. */
import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AutocompleteItem, decodePrintableKey, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ModalEditor } from "../package/index.ts";
import { listen, Tray } from "./context.ts";
import { Agents, observe } from "./agents.ts";
import { mentioned, named, Places, show, visit } from "./places.ts";
import { Effort, Engine, Tools } from "./engine.ts";
import { clean as cleanRow, type Color, DIVIDER, EDGES, fill, Popup, route, sides, type View } from "./modal.ts";
import { look } from "./look.ts";
import { Turns } from "./turns.ts";
import { Reader } from "./reader.ts";
import { execFile } from "node:child_process";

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
type Footer = { rows: number; branch: () => string | null };
type Head = ReturnType<ReturnType<typeof look>>;

// The editor keeps the focus and every key while a pop-up is open; the pop-up only
// draws. Pi's own custom dialogs restore saved text on close, which would overwrite
// concurrent edits and reset undo.
function protectDraft(editor: ModalEditor, ctx: ExtensionContext, tray: Tray, agents: Agents, places: Places, tools: Tools,
                      effort: Effort, footer: Footer, head: () => Head,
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
  const snapshot = () => ({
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
      head: [fg("muted", [ctx.model ? draft.model.slice(draft.model.indexOf("/") + 1) : "no model", draft.effort, footer.branch()].filter(Boolean).map(s => cleanRow(String(s))).join(" · "))],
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
      hint: fg("toolTitle", label + " → " + lead),
      keys: [fg("border", "Esc edit"), fg("accent", "\x1b[7m" + theme.bold(" Ctrl-Y send ") + "\x1b[27m")],
    };
  }

  // Pi's completion stays the engine and the draft stays the filter; only its list is drawn here.
  function completion(): View | undefined {
    const list = host.autocompleteList;
    if (!list || !editor.isShowingAutocomplete()) return;
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    const { line, col } = editor.getCursor();
    const before = (editor.getLines()[line] ?? "").slice(0, col).trimStart();
    const command = before.match(/^\/(\S*)( ?)/);
    const prefix = host.autocompletePrefix;
    const kind = command && !command[2] && host.autocompleteState !== "force" ? "commands"
      : command && !/^["@]/.test(prefix) && host.autocompleteState !== "force" ? command[1] : "paths";
    return {
      title: "Pi", about: cleanRow(kind),
      query: { text: cleanRow(kind === "commands" ? before : prefix), ghost: "Keep typing…" },
      rows: list.filteredItems.map(item => ({
        title: (kind === "commands" ? "/" : "") + (item.label || item.value),
        detail: item.description || (kind === "paths" ? "In this folder" : kind === "commands" ? "Command" : "Value for /" + kind),
      })),
      selected: list.selectedIndex,
      pick: index => { list.setSelectedIndex(index); editor.handleInput("\t"); },
      hint: fg("muted", kind === "paths" ? "Path only · no file contents" : "Completing does not run the command"),
      keys: [fg("muted", "↑ ↓ move"), fg("border", "↵ choose")],
    };
  }

  const inspected = () => preview ? previewed(preview) : agents.open ? agents.view() : places.open ? places.view()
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

  /** One row: agents left, tools in the middle, tool output right. Keys go first when it is narrow. */
  function summary(width: number) {
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    const { total } = agents;
    const calls = tools.calls.length;
    const who = total ? fg("toolTitle", total + (total === 1 ? " agent ↗" : " agents ↗")) : fg("muted", total === 0 ? "no agents" : "? agents");
    const count = calls + (calls === 1 ? " call" : " calls");
    const right = reader.news ? fg("syntaxType", "↓ New below") + fg("muted", " G")
      : fg("muted", "Ctrl-O " + (ctx.ui.getToolsExpanded() ? "collapse" : "expand"));
    const layouts = [
      [who + fg("muted", " F7"), fg("border", "Tools · " + count) + fg("muted", " Ctrl-Alt-T")],
      [who + fg("muted", " F7"), fg("border", "Tools · " + count)],
      [who, fg("border", "Tools · " + count)],
      [who, fg("border", count)],
    ];
    const [left, middle] = layouts.find((layout, i) => visibleWidth(layout.join("") + right) + (i < 3 ? 4 : 2) <= width) ?? [who, ""];
    const at = Math.max(visibleWidth(left) + 1, Math.min(Math.floor((width - visibleWidth(middle)) / 2), width - visibleWidth(middle + right) - 2));
    return sides(left + " ".repeat(Math.max(0, at - visibleWidth(left))) + middle, right, width);
  }

  // Space starts the same keys as in Neovim, wherever it would do nothing else: in Normal mode, unless it is
  // what a command such as f or r waits for.
  const chords: Record<string, { says: string; go: () => void }> = {
    c: { says: "chat", go: () => reader.open ? reader.leave() : reader.enter() },
    gd: { says: "changes", go: () => visit(pair => `v:lua.SourceFirstShow('${pair}')`, lost) },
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
  const waiting = () => reader.open ? reader.waiting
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

  let boxTop = 0;
  editor.render = total => {
    // One cell of air on each side, like Pi's own messages.
    const air = total >= 44 ? 1 : 0;
    const width = total - 2 * air;
    const { theme } = ctx.ui;
    const fg = theme.fg.bind(theme);
    const { rows } = tui.terminal;
    const open = !!inspected();
    const list = host.autocompleteList;
    if (list) list.render = () => [];
    const inner = Math.max(1, width - 2);
    const [above, ...text] = render(inner);
    const below = text.pop() ?? "";

    const reading = reader.open ? reader.status() : undefined;
    const label = reading?.label ?? host.getModeLabel();
    const [color, hint]: [Color, string] = typed !== undefined ? [reading?.color ?? "accent",
      "Space " + typed + "…  " + Object.entries(chords).filter(([keys]) => keys.startsWith(typed!)).map(([keys, { says }]) => keys + " " + says).join(" · ")]
      : reading ? [reading.color, reading.keys.join(" · ")]
      : label.startsWith(" INSERT") ? ["success", "Ctrl-Y submit · Enter newline · Esc normal"]
      : label.startsWith(" EX") ? ["warning", "Esc cancel · Enter run"]
      : label.startsWith(" V") ? ["border", "Esc normal · y copy · d cut"]
      : ["accent", "Space c chat · Space gd changes · i insert · Enter preview · Space ? keys"];
    const away = head()?.focused === false;
    const name = theme.bold(truncateToWidth(label, width, "… "));
    const badge = (away ? fill("surface", fg("muted", name), visibleWidth(name)) : theme.inverse(fg(color, name))) + (reading?.says ? " " + reading.says : "");
    // Short panes keep the badge, the box and the recipient; the rest returns with the space.
    const roomy = rows >= 18;
    const out: string[] = [];
    if (roomy) out.push(summary(width));
    if (rows >= 24) out.push(fg(DIVIDER, "─".repeat(width)));
    // Whole items only, the most useful first.
    const items = hint.split(" · ");
    // Keep the whole chord menu at 80 columns without cutting an item.
    const compact = typed !== undefined && visibleWidth(badge + hint) >= width;
    let help = "";
    for (let n = items.length; n > 0 && !help; n--) {
      const some = (roomy || reading || typed !== undefined || color === "accent"
        ? items.slice(0, n) : [items[0], "⇧↵ preview"].slice(0, n)).join(compact ? "  " : " · ");
      if (visibleWidth(badge + some) < width) help = some;
    }
    out.push(sides(badge, open ? "" : fg("muted", help), width));
    out.push(...tray.rows(ctx, width, roomy ? 3 : 1));

    // The box takes the mode's color only while typing lands in it, and steps back while you read.
    const blind = open || !editor.focused || !!reading;
    const tone = blind || away ? DIVIDER : color;
    const paper = reading ? "mantle" : "panel";
    const rule = ([left, line, right]: readonly string[], drawn: string) => {
      const hidden = stripTerminalSequences(drawn).match(/[↑↓] \d+ more/)?.[0];
      const start = left + (hidden ? line + " " + hidden + " " : "");
      return fill(paper, fg(tone, truncateToWidth(start + line.repeat(Math.max(0, width - visibleWidth(start) - 1)), width - 1, "") + right), width);
    };
    if (!editor.getText() && !reading) {
      const ghost = "Ask Pi…   / commands   @ paths";
      // The first space is the cell under the cursor.
      text[0] = fg("muted", text[0].replace(" ", ghost[0]).trimEnd() + truncateToWidth(ghost.slice(1), inner - 1, "…", true));
    }
    // An open pop-up reads the keys, so no cursor may suggest that typing lands here.
    const lines = reading ? text.map(line => fg("muted", stripTerminalSequences(line)))
      : blind ? text.map(line => line.replace(/\x1b_pi:[^\x07]*\x07/g, "")) : text;
    while (lines.length < (rows >= 24 ? 3 : roomy ? 2 : 1)) lines.push("");
    const [left, right] = EDGES.side.map(line => fill(paper, fg(tone, line), 1));
    boxTop = out.length;
    out.push(rule(EDGES.top, above ?? ""), ...lines.map(line => left + fill(paper, line, inner) + right), rule(EDGES.bottom, below));
    if (reading && (roomy || reader.news)) {
      const right = !roomy && reader.news ? fg("syntaxType", "↓ New below") + fg("muted", " G") : fg("muted", "Space ? keys");
      out.push(sides(fg("muted", editor.getText() ? "Draft · not sent" : ""), right, width));
    }
    else if (roomy) out.push(sides(fg("border", "@ path") + fg("muted", "   / commands" + (width >= 40 ? "   F9 code" : "")), fg("accent", "Preview ⇧↵"), width));
    height = out.length;
    popup.sync();
    return air ? out.map(line => " " + line + " ") : out;
  };

  // Pi's editor works in its own rows and columns, inside the box.
  editor.handleMouse = event => {
    if (event.type === "click" && inspected()) return { handled: true };
    const left = event.width >= 44 ? 2 : 1;
    return click?.({ ...event, x: Math.max(0, event.x - left), y: event.y - boxTop, width: event.width - left });
  };

  editor.handleInput = data => {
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
  return () => !preview && !agents.open && !places.open && !tools.open && !effort.open && editor.focused;
}

/** Who gets the next message, and how to stop them while they work. Usage and cost stay in /session. */
function bottom(ctx: ExtensionContext, footer: Footer, head: Head, tall: boolean, agents: Agents, statuses: string[], width: number) {
  const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
  const stop = agents.open ? "F7 close, then F8 stop lead" : "F8 stop lead";
  const children = agents.total;
  const remaining = children === undefined ? "children unknown" : children ? children + " still active" : "";
  const activity = !ctx.isIdle() ? fg("syntaxType", "  working") + fg("muted", " · " + stop)
    : remaining && (agents.held || agents.status === "stopped") ? fg("warning", " · " + remaining) : "";
  const left = " " + fg("toolTitle", "To " + route(ctx).lead) + (agents.held ? fg("warning", "  Lead tools held") : "") + activity;
  const provider = cleanRow(ctx.model?.provider ?? "no model") + " · ";
  const right = head && !head.shown ? head.brief(width - visibleWidth(left) - 2) + " "
    : fg("muted", [provider + "/session ", "/session ", ""].find(text => visibleWidth(left + text) < width) ?? "");
  const out = [fill("surface", sides(left, right, width), width)];
  // Other extensions report below it. Keep their words, not their colors. Neovim has its messages on the
  // same row, so while there is room it stays, and the two bars line up.
  const said = statuses.map(cleanRow).filter(Boolean).join(" · ");
  if (said || tall) out.push(fg("muted", truncateToWidth(" " + said, width, "…")));
  footer.rows = out.length;
  return out;
}

export default function sourceFirst(pi: ExtensionAPI) {
  const tray = new Tray();
  let stop: ReturnType<typeof listen>;
  let panel: Agents | undefined;
  let tools: Tools | undefined;
  let turns: Turns | undefined;
  // Not agent_start: background agents that report back start runs too, and those belong to what you asked before.
  pi.on("before_agent_start", async event => { if (event.messageType === "user") await turns?.mark(); });
  pi.on("agent_settled", () => { void turns?.compare(); });
  const head = look(pi, () => panel?.status ?? "idle", () => turns?.note ?? "");
  observe(pi, () => panel);
  pi.on("session_shutdown", async () => {
    panel?.close();
    turns?.close();
    panel = tools = turns = undefined;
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
    const agents = new Agents(pi, ctx, () => redraw());
    panel = agents;
    const places = new Places(ctx, () => redraw());
    const inspector = tools = new Tools(pi, ctx, () => redraw());
    const engine = new Engine(pi, ctx);
    const effort = new Effort(engine, ctx, () => redraw());
    const footer: Footer = { rows: 1, branch: () => null };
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
      editor.setClipboardReadFn(() => editor.getRegister());
      editor.setExCommandSettings({ piDispatch: false, copyInputToClipboard: false });
      if (!editor.preflightHost()) return block("Incompatible Vim host");
      const ready = protectDraft(editor, ctx, tray, agents, places, inspector, effort, footer, head, tui, kb);
      if (!ready) return block("Incompatible Pi submit API");
      available = ready;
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

    if (available) ctx.ui.setFooter((tui, _theme, data) => {
      footer.branch = () => data.getGitBranch();
      return { invalidate() {}, render: width => bottom(ctx, footer, head(), tui.terminal.rows >= 24, agents, [...data.getExtensionStatuses().values()], width) };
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
