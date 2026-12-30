/** Loaded explicitly for the Source First lead. No settings writes or tool toggles. */
import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ModalEditor } from "../package/index.ts";
import { listen, Tray } from "./context.ts";
import { Agents, observe } from "./agents.ts";
import { mentioned, Places } from "./places.ts";
import { Engine } from "./engine.ts";
import { look } from "./look.ts";

// Keep the preview inside the editor. Pi's non-overlay custom dialog restores
// saved text on close, which would overwrite concurrent edits and reset undo.
function protectDraft(editor: ModalEditor, ctx: ExtensionContext, tray: Tray, agents: Agents, places: Places,
                      tui: ConstructorParameters<typeof ModalEditor>[0],
                      kb: ConstructorParameters<typeof ModalEditor>[2]) {
  // Pi 1.11–1.12 have no public pre-submit hook. Gate the single TUI method that
  // expands paste markers and clears undo, BEFORE it mutates the draft.
  const host = editor as unknown as { submitValue(): void };
  if (typeof host.submitValue !== "function") return false;
  const submit = host.submitValue.bind(editor);
  const render = editor.render.bind(editor);
  const handle = editor.handleInput.bind(editor);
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
    draft: ReturnType<typeof snapshot>; follow: boolean; offset: number;
    width?: number; lines?: string[];
  } | undefined;
  function review(follow: boolean) {
    if (tray.count && /^[!/]/.test(editor.getExpandedText().trimStart())) {
      ctx.ui.notify("Remove staged context with F6 before a slash or shell command.", "warning");
      return;
    }
    const draft = snapshot();
    if (draft.text) preview = { draft, follow, offset: 0 };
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

  editor.render = width => {
    if (agents.open) return agents.render(width, tui.terminal.rows);
    if (places.open) return places.render(width, tui.terminal.rows);
    if (!preview) {
      const hint = editor.getMode() === "insert"
        ? "⇧Enter review"
        : "Enter review · i insert";
      return [...tray.render(ctx, width), ...render(width), ctx.ui.theme.fg("muted", truncateToWidth(hint + " · F7 agents · F8 stop · F9 code", width))];
    }
    const { draft, follow } = preview;
    const label = draft.text.startsWith("/") ? "Slash input"
      : draft.text.startsWith("!") && (draft.idle || !follow) ? "Shell"
      : draft.idle ? "Send" : follow ? "Follow-up" : "Steer";
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    if (!preview.lines || preview.width !== width) {
      preview.lines = wrapTextWithAnsi(clean(draft.text), Math.max(1, width - 2));
      preview.width = width;
    }
    const body = preview.lines;
    const height = Math.max(2, Math.min(12, Math.floor(tui.terminal.rows / 3)));
    const start = preview.offset = Math.min(preview.offset, Math.max(0, body.length - height));
    const lines = body.slice(start, start + height);
    const page = body.length > height ? ` · ${start + 1}–${start + lines.length}/${body.length} j/k` : "";
    return [
      fg("accent", "Review · " + label + " · " + draft.id.slice(-8)),
      fg("muted", clean(draft.name).replaceAll("\n", " ")),
      ...lines.map(line => "  " + line),
      fg("warning", "Ctrl-Y confirm · Esc edit" + page),
    ].map(line => truncateToWidth(line, width));
  };

  editor.handleInput = data => {
    // Inspection is not a control surface: never interpret F8 as stopping a child.
    if (!preview && !tray.open && !places.open && agents.input(data)) return;
    if (!preview && !tray.open && places.input(data)) return;
    if (kb.matches(data, "app.interrupt")) {
      preview = undefined;
      tray.open = false;
      editor.onEscape?.();
      tui.requestRender();
      return;
    }
    if (preview) {
      if (matchesKey(data, "ctrl+y") && preview.lines) {
        const { draft, follow } = preview;
        preview = undefined;
        if (JSON.stringify(snapshot()) !== JSON.stringify(draft)) {
          ctx.ui.notify("Draft, recipient or run state changed. Review again.", "warning");
        } else {
          confirm(draft.text, follow);
        }
      } else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        preview = undefined;
      } else if (data === "j" || matchesKey(data, "down")) preview.offset++;
      else if (data === "k" || matchesKey(data, "up")) preview.offset = Math.max(0, preview.offset - 1);
      else if (matchesKey(data, "pageDown")) preview.offset += 2;
      else if (matchesKey(data, "pageUp")) preview.offset = Math.max(0, preview.offset - 2);
      tui.requestRender();
      return;
    }
    if (tray.input(data)) {
      tui.requestRender();
      return;
    }
    if (kb.matches(data, "app.message.followUp")) return review(true);
    if (matchesKey(data, "shift+enter")) return review(false);
    if (editor.isShowingAutocomplete()) {
      if (matchesKey(data, "escape")) return CustomEditor.prototype.handleInput.call(editor, data);
      if (matchesKey(data, "enter")) return handle("\t");
    }
    if (editor.getMode() === "insert" && matchesKey(data, "enter")) return handle("\n");
    handle(data);
  };
  return () => !preview && !agents.open && !places.open && editor.focused;
}

export default function sourceFirst(pi: ExtensionAPI) {
  look(pi);
  const activity = new Map<string, { calls: number; errors: number }>();

  const tray = new Tray();
  let stop: ReturnType<typeof listen>;
  let panel: Agents | undefined;
  observe(pi, () => panel);
  pi.on("session_shutdown", async () => {
    panel?.close();
    panel = undefined;
    await stop?.();
    stop = undefined;
    tray.clear();
  });
  pi.on("session_tree", (_event, ctx) => {
    if (tray.count) ctx.ui.notify("Branch changed; staged source cleared.", "warning");
    tray.clear();
  });

  pi.on("session_start", (_event, ctx) => {
    activity.clear();
    if (ctx.mode !== "tui") return;
    const conflict = ctx.ui.getEditorComponent() !== undefined;
    let available: (() => boolean) | undefined;
    let redraw = () => {};
    const agents = new Agents(pi, ctx, () => redraw());
    panel = agents;
    const places = new Places(ctx, () => redraw());
    ctx.ui.setEditorComponent((tui, theme, kb) => {
      function block(reason: string) {
        ctx.ui.notify(reason + ". Prompt disabled; try SOURCE_FIRST_NATIVE_PI=1.", "error");
        const blocked = new CustomEditor(tui, theme, kb);
        blocked.handleInput = data => { if (matchesKey(data, "ctrl+d")) ctx.shutdown(); };
        blocked.render = width => [truncateToWidth("Prompt disabled · Ctrl-D exit", width)];
        return blocked;
      }
      if (conflict) return block("Another Pi prompt editor is active");
      const badge = (color: "success" | "accent" | "border" | "warning") =>
        (text: string) => ctx.ui.theme.fg(color, "\x1b[7m" + text + "\x1b[27m");
      const editor = new ModalEditor(tui, theme, kb, {
        labelColorizers: {
          insert: badge("success"), normal: badge("accent"),
          visual: badge("border"), ex: badge("warning"),
        },
        selectionColorizer: (text) => ctx.ui.theme.bg("selectedBg", text),
      });
      editor.setNotifyFn((message) => ctx.ui.notify(message, "warning"));
      editor.setQuitFn(() => ctx.shutdown());
      editor.setClipboardMirrorPolicy("never");
      editor.setClipboardReadFn(() => editor.getRegister());
      editor.setExCommandSettings({ piDispatch: false, copyInputToClipboard: false });
      if (!editor.preflightHost()) return block("Incompatible Vim host");
      const ready = protectDraft(editor, ctx, tray, agents, places, tui, kb);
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

    // CLI extensions start before the user's extensions. A later (including
    // async) replacement can otherwise silently restore Enter-to-send. Check
    // at dispatch, not just once at startup, and leave native popups alone
    // while the configured editor factory is still ours.
    const owner = ctx.ui.getEditorComponent();
    if (owner && available) {
      stop = listen(ctx, tray, () => owner === ctx.ui.getEditorComponent() && !!available?.(), redraw, agents,
        () => mentioned(ctx), new Engine(pi, ctx));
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

  // Count only metadata emitted by this Pi instance, never arguments, results or drafts.
  pi.on("tool_execution_start", ({ toolName }) => {
    const item = activity.get(toolName) ?? { calls: 0, errors: 0 };
    item.calls++;
    activity.set(toolName, item);
  });
  pi.on("tool_execution_end", ({ toolName, isError }) => {
    const item = activity.get(toolName);
    if (item && isError) item.errors++;
  });

  async function toolbox(ctx: ExtensionContext, query = "") {
    if (!ctx.hasUI) return;
    const selected = new Set(pi.getActiveTools());
    const all = pi.getAllTools();
    const needle = query.trim().toLowerCase();
    const tools = all.filter(t => [t.name, t.namespace?.name, t.exposure, t.sourceInfo.source]
      .some(value => value?.toLowerCase().includes(needle)))
      .sort((a, b) => (activity.get(b.name)?.calls ?? 0) - (activity.get(a.name)?.calls ?? 0)
        || a.name.localeCompare(b.name));
    if (!tools.length) return ctx.ui.notify("No matching tools.", "info");
    const rows = tools.map(t => {
      const count = activity.get(t.name);
      const state = selected.has(t.name) ? "+" : "-";
      return `${state} ${t.name}  · ${t.exposure}${count ? "  · " + count.calls + (count.calls === 1 ? " call, " : " calls, ") + count.errors + " errors" : ""}`;
    });
    const picked = await ctx.ui.select(`Tools · + selected / - not selected · ${tools.length} shown`, rows);
    if (!picked) return;
    const tool = tools[rows.indexOf(picked)];
    if (!tool) return;
    const count = activity.get(tool.name);
    const detail = [
      tool.name + "  ·  " + tool.sourceInfo.source,
      "Exposure: " + tool.exposure + "  ·  selected: " + (selected.has(tool.name) ? "yes" : "no"),
      "Observed since load: " + (count?.calls ?? 0) + " calls, " + (count?.errors ?? 0) + " errors",
      "Selection is not a permission boundary.",
    ];
    if (tool.namespace) detail.splice(1, 0, "Namespace: " + tool.namespace.name);
    await ctx.ui.select(detail.join("\n"), ["Close"]);
  }

  pi.registerCommand("toolbox", {
    description: "Inspect tool exposure and observed calls; optional name or source filter",
    handler: (args, ctx) => toolbox(ctx, args),
  });
  pi.registerShortcut("ctrl+alt+t", {
    description: "Inspect tools without replacing the draft",
    handler: (ctx) => toolbox(ctx),
  });
}
