/** Every code a log can contain: what it means, where it is written and what to look at next. */
export type Level = "info" | "warn" | "error";
export interface Meaning {
  level: Level;
  means: string;
  source: string;
  causes?: readonly string[];
  /** What the entry cannot tell. */
  unknown?: string;
  next?: string;
  /** The codes that end what this one starts. */
  ends?: readonly string[];
  /** The code that says this is over. */
  clears?: string;
  /** Concluded by --diagnose, never written. */
  derived?: true;
}
const bridge = "source-first/core/context.ts";
const define = <T extends Record<string, Meaning>>(codes: T) => codes;

export const codes = define({
  // Neovim asking Pi for something. Neovim writes the outcome, so a helper that dies is still recorded.
  "bridge.sent": {
    level: "info", means: "Neovim sent Pi a request", source: "source-first/nvim/log.lua",
    ends: ["bridge.ok", "bridge.refused", "bridge.stale", "bridge.unpaired", "bridge.bad_request", "bridge.timeout", "bridge.unreachable",
      "bridge.bad_reply", "bridge.tmux_failed", "bridge.helper_timeout", "bridge.helper_failed"],
  },
  "bridge.received": { level: "info", means: "Pi received a request from Neovim", source: "source-first/pi/context.ts" },
  "bridge.answered": { level: "info", means: "Pi carried out a request and answered", source: "source-first/pi/context.ts" },
  "bridge.declined": {
    level: "info", means: "Pi received a request and said no", source: "source-first/pi/context.ts",
    causes: ["A pop-up or preview was open in Pi", "The list of staged source was full", "The model or effort is not available"],
  },
  "bridge.invalid": {
    level: "warn", means: "Pi rejected a request that did not match its pane, checkout or session", source: "source-first/pi/context.ts",
    causes: ["The pane, tab or session changed while the request was on its way", "tmux did not answer Pi in time"],
  },
  "bridge.ok": { level: "info", means: "A request to Pi succeeded", source: "source-first/nvim/log.lua" },
  "bridge.refused": {
    level: "info", means: "Pi refused a request and gave you the reason", source: bridge,
    causes: ["A pop-up or preview was open in Pi", "The list of staged source was full"],
  },
  "bridge.stale": {
    level: "info", means: "The choice was made for a conversation that is no longer visible, so nothing changed", source: bridge,
  },
  "bridge.unpaired": {
    level: "warn", means: "Neovim could not find its Pi", source: bridge,
    causes: ["The Pi pane is closed or has exited", "Pi runs without the Source First adapter", "The window was changed by hand"],
    next: "source-first --fleet",
  },
  "bridge.bad_request": {
    level: "info", means: "The file was outside this checkout, in Git's own folder or not saved yet", source: bridge,
  },
  "bridge.timeout": {
    level: "error", means: "Pi accepted the connection but did not answer in time", source: bridge,
    causes: ["Pi was busy or frozen", "Pi waited for tmux", "The computer was overloaded"],
    unknown: "Whether Pi carried out the request. Check in Pi before you repeat it.",
    next: "Look for bridge.received with the same op, and for pi.paused at that time",
  },
  "bridge.unreachable": {
    level: "error", means: "The connection to Pi failed", source: bridge,
    causes: ["Pi had just exited or was reloading", "The socket in /tmp was deleted"],
    next: "Reopen Pi with Ctrl-S | then p, or type /reload in it",
  },
  "bridge.bad_reply": {
    level: "error", means: "Pi's answer was incomplete or not understood", source: bridge,
    causes: ["Pi exited while answering", "Pi and Neovim run different versions of Source First"],
    unknown: "Whether Pi carried out the request.",
  },
  "bridge.tmux_failed": {
    level: "error", means: "tmux did not answer the helper", source: bridge,
    causes: ["The tmux server is overloaded or gone"], next: "source-first --fleet",
  },
  "bridge.helper_timeout": {
    level: "error", means: "Neovim stopped the helper because it took too long", source: "source-first/nvim/log.lua",
    causes: ["The computer was overloaded", "tmux and Pi were both slow"], unknown: "Whether Pi carried out the request.",
  },
  "bridge.helper_failed": {
    level: "error", means: "The helper could not start or crashed", source: "source-first/run",
    causes: ["The pinned Bun is missing", "The checkout of Source First was being changed"], next: "source-first --doctor",
  },
  "link.ready": { level: "info", means: "Pi is ready for requests from Neovim", source: "source-first/pi/context.ts" },
  "link.failed": {
    level: "error", means: "Pi could not open its connection for Neovim", source: "source-first/pi/context.ts",
    causes: ["/tmp is full or not writable", "tmux did not answer", "Pi was not in a Source First pane"], next: "Type /reload in Pi",
  },

  // Pi
  "session.started": { level: "info", means: "A Pi conversation opened", source: "source-first/pi/watch.ts" },
  "session.ended": { level: "info", means: "A Pi conversation closed normally", source: "source-first/pi/watch.ts" },
  "run.started": {
    level: "info", means: "Pi started working on a message", source: "source-first/pi/watch.ts", ends: ["run.done", "run.failed", "run.aborted"],
  },
  "run.done": { level: "info", means: "Pi finished", source: "source-first/pi/watch.ts" },
  "run.failed": {
    level: "error", means: "Pi's work ended with an error", source: "source-first/pi/watch.ts",
    causes: ["The model provider failed"], next: "Read the message in Pi. The log does not keep it.",
  },
  "run.aborted": { level: "info", means: "Pi's work was interrupted", source: "source-first/pi/watch.ts" },
  "provider.sent": {
    level: "info", means: "Pi sent a request to the model provider", source: "source-first/pi/watch.ts",
    ends: ["provider.done", "provider.failed", "provider.aborted"],
  },
  "provider.responded": {
    level: "info", means: "The provider, or a proxy in front of it, accepted the request", source: "source-first/pi/watch.ts",
    unknown: "Whether the model has started. A local proxy accepts at once; provider.output is the first sign of the model.",
  },
  "provider.output": { level: "info", means: "The first text, thinking or tool call from the model arrived", source: "source-first/pi/watch.ts" },
  "provider.done": { level: "info", means: "The provider's answer was complete", source: "source-first/pi/watch.ts" },
  "provider.aborted": { level: "info", means: "The provider's answer was interrupted", source: "source-first/pi/watch.ts" },
  "provider.http_error": {
    level: "warn", means: "The provider answered with an HTTP error. Pi may have tried again.", source: "source-first/pi/watch.ts",
    causes: ["429: a rate or usage limit", "401 or 403: signed out or not allowed", "500 and above: a problem at the provider"],
  },
  "provider.failed": {
    level: "error", means: "The answer from the provider ended with an error", source: "source-first/pi/watch.ts",
    causes: ["The connection dropped", "A usage limit", "The conversation was too long"], next: "Read the message in Pi. The log does not keep it.",
  },
  "tool.started": { level: "info", means: "Pi started a tool", source: "source-first/pi/watch.ts", ends: ["tool.done", "tool.failed"] },
  "tool.done": { level: "info", means: "A tool returned", source: "source-first/pi/watch.ts" },
  "tool.failed": {
    level: "info", means: "A tool returned an error to the model", source: "source-first/pi/watch.ts",
    causes: ["Often harmless, such as a search without matches"],
  },
  "dialog.opened": {
    level: "info", means: "Pi asked you something and waited", source: "source-first/pi/watch.ts", ends: ["dialog.closed"],
  },
  "dialog.closed": { level: "info", means: "You answered or dismissed Pi's question", source: "source-first/pi/watch.ts" },
  "pi.paused": {
    level: "warn", means: "Pi did nothing at all for a while, then continued", source: "source-first/pi/watch.ts",
    causes: ["High cpu: Pi was busy computing", "Low cpu: it waited for the disk or another program, or the computer slept"],
  },
  "agents.ok": { level: "info", means: "Pi can see its background agents", source: "source-first/pi/agents.ts" },
  "agents.no_reply": {
    level: "info", means: "Nothing answered when Pi asked about background agents", source: "source-first/pi/agents.ts",
    causes: ["pi-subagents is not installed or has not loaded yet"], unknown: "Whether any agents are running.",
  },
  "agents.rejected": {
    clears: "agents.ok",
    level: "warn", means: "pi-subagents refused to report its agents", source: "source-first/pi/agents.ts", unknown: "Whether any agents are running.",
  },
  "agents.mismatch": {
    clears: "agents.ok",
    level: "warn", means: "pi-subagents reported for another session or an unknown version", source: "source-first/pi/agents.ts",
    causes: ["The session had just changed", "pi-subagents was updated"], unknown: "Whether any agents are running.",
  },
  "agents.bad_data": {
    clears: "agents.ok",
    level: "warn", means: "The report about background agents was not understood", source: "source-first/pi/agents.ts",
    causes: ["pi-subagents was updated"], unknown: "Whether any agents are running.",
  },
  "history.failed": {
    level: "warn", means: "Pi could not save activity history", source: "source-first/pi/activity.ts",
    causes: ["The pinned Bun is missing", "The computer was overloaded"], next: "source-first --doctor",
  },

  // Pi tabs
  "tab.opened": { level: "info", means: "A new Pi tab opened", source: "source-first/pi/tab-host.ts" },
  "tab.switched": { level: "info", means: "Another Pi tab became visible", source: "source-first/pi/tab-host.ts" },
  "tab.closed": { level: "info", means: "You closed a Pi tab", source: "source-first/pi/tab-host.ts" },
  "tab.open_failed": {
    level: "error", means: "A new Pi tab did not start within seven seconds", source: "source-first/pi/tab-host.ts",
    causes: ["Pi exited at once", "The computer was overloaded"], next: "Start pi in a shell and read its message",
  },
  "tab.refused": {
    level: "info", means: "A tab change was refused because something had changed, or was not allowed", source: "source-first/pi/tab-host.ts",
  },
  "tab.tmux_failed": {
    level: "error", means: "tmux failed or did not answer during a tab change", source: "source-first/pi/tab-host.ts",
  },
  "tab.exited": {
    level: "warn", means: "The Pi in a background tab stopped, but its tab is still there", source: "source-first/pi/tab-host.ts",
    next: "Switch to the tab to read its last output",
  },
  "tab.gone": { level: "info", means: "A Pi tab is no longer in the list", source: "source-first/pi/tab-host.ts" },
  "tab.vanished": {
    level: "error", means: "A Pi tab disappeared, and nothing recorded that it was closed", source: "source-first/core/diagnose.ts", derived: true,
    causes: ["Its process was killed", "Its tmux session was closed by hand"], next: "Space tr in Pi lists saved conversations",
  },
  "tab.lost": {
    clears: "tab.restored",
    level: "warn", means: "Pi could not read its list of tabs", source: "source-first/pi/tab-host.ts",
    causes: ["tmux did not answer", "The Neovim or Pi pane was closed or moved"],
  },
  "tab.restored": { level: "info", means: "Pi can read its list of tabs again", source: "source-first/pi/tab-host.ts" },

  // Neovim
  "editor.started": { level: "info", means: "Neovim started and its whole configuration loaded", source: "source-first/nvim/log.lua" },
  "editor.config_failed": {
    level: "error", means: "Neovim started, but its configuration stopped at an error", source: "source-first/nvim/init.lua",
    causes: ["A Neovim version that Source First does not support", "A mistake in source-first/nvim"],
    next: "Start Neovim again and read the first error, then source-first --doctor",
  },
  "editor.exited": { level: "info", means: "Neovim closed normally", source: "source-first/nvim/log.lua" },
  "editor.paused": {
    level: "warn", means: "Neovim did nothing at all for a while, then continued", source: "source-first/nvim/log.lua",
    causes: ["High cpu: a plugin or a large file kept it busy", "Low cpu: it waited for the disk or another program, or the computer slept"],
  },
  "git.timeout": {
    level: "warn", means: "Git took too long and was stopped", source: "source-first/nvim/changes.lua",
    causes: ["A very large repository", "A slow disk"],
  },
  "git.failed": {
    level: "warn", means: "Git could not report the state of the checkout", source: "source-first/nvim/changes.lua",
    causes: ["Git is missing", "The repository is damaged or being changed"], next: "git status",
  },
  "git.slow": { level: "info", means: "Git needed more than two seconds", source: "source-first/nvim/changes.lua" },
  "save.refused": {
    level: "info", means: "Space ww did not save, because the file had changed on disk", source: "source-first/nvim/changes.lua",
    next: "Space gu compares both versions",
  },

  // The launcher and the log itself
  "launcher.failed": {
    level: "error", means: "source-first stopped with an error", source: "source-first/core/cli.ts", next: "Run the same command again and read its message",
  },
  "launcher.check_failed": {
    level: "error", means: "source-first found a program or setting it cannot work with", source: "source-first/core/cli.ts", next: "source-first --doctor",
  },
  "launcher.missing_bun": {
    level: "error", means: "The pinned Bun is not installed. Only the last time is kept.", source: "source-first/run", next: "mise install",
  },
  "log.lost": {
    level: "warn", means: "Entries before this one could not be written", source: "source-first/pi/log.ts",
    causes: ["The disk was full", "The log folder was not writable"],
  },
  "process.died": {
    level: "error", means: "The process ended without closing normally, some time after this last entry", source: "source-first/core/diagnose.ts", derived: true,
    causes: ["It crashed or was killed", "Its pane, terminal or tmux server was closed", "The computer restarted"],
    unknown: "Which of these it was.",
  },
});
export type Code = keyof typeof codes;
export const isCode = (code: unknown): code is Code => typeof code === "string" && Object.hasOwn(codes, code);
export const meaning = (code: Code): Meaning => codes[code];

/** How the bridge helper tells Neovim why it failed. nvim/log.lua has the same numbers. */
export const exits = {
  "bridge.refused": 10,
  "bridge.timeout": 11,
  "bridge.unreachable": 12,
  "bridge.bad_reply": 13,
  "bridge.stale": 14,
  "bridge.unpaired": 15,
  "bridge.bad_request": 16,
  "bridge.tmux_failed": 17,
} as const satisfies Partial<Record<Code, number>>;
