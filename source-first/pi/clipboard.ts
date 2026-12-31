/**
 * p in the prompt pastes what is newest: the system clipboard, or your last yank or delete in the
 * prompt. The prompt only reads the clipboard. What you delete from a draft stays in Pi.
 */
import { execFile, spawnSync } from "node:child_process";
import { getClipboardReadCommands } from "../package/clipboard-platform.ts";
import type { ModalEditor } from "../package/index.ts";

type Command = { command: string; args: string[] };
const LIMIT = { encoding: "utf8", timeout: 750, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" } as const;
const SETTLED = 120; // milliseconds after the last change, so that holding x starts nothing
const mac = process.platform === "darwin";
// Without a locale pbpaste does not answer in UTF-8.
const env = () => mac ? { ...process.env, LC_ALL: "en_US.UTF-8" } : process.env;
const reads = (): Command[] => mac ? [{ command: "pbpaste", args: [] }] : getClipboardReadCommands();
// macOS counts the changes, so yanking the same text again is still newer. Elsewhere the text has to do.
const stamps = (): Command[] => mac ? [{ command: "osascript",
  args: ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount'] }] : reads();

function ask(commands: Command[]) {
  for (const { command, args } of commands) {
    const { error, status, stdout } = spawnSync(command, args, { ...LIMIT, env: env(), stdio: ["ignore", "pipe", "ignore"] });
    if (!error && status === 0) return stdout;
  }
}

export function pasteNewest(editor: ModalEditor) {
  // pi-vim 0.16 has no public hook for a change of its register. Without this one p stays local, as before.
  const host = editor as unknown as { writeToRegister?: (text: string, source?: string) => void; preferRegisterForPut?: boolean };
  const write = host.writeToRegister?.bind(editor), keep = editor.setRegister.bind(editor);
  if (!write || typeof host.preferRegisterForPut !== "boolean") return editor.setClipboardReadFn(() => editor.getRegister());

  // The clipboard as it was at your last change here. No answer yet means that change is the newest thing.
  let own = false, seen: { stamp?: string } | undefined, timer: ReturnType<typeof setTimeout> | undefined, change = 0;
  const changed = () => {
    host.preferRegisterForPut = false; // so that p asks below
    own = editor.getRegister() !== "";
    seen = undefined;
    const mine = ++change;
    clearTimeout(timer);
    if (!own) return;
    timer = setTimeout(() => {
      const next = ([first, ...rest]: Command[]) => {
        if (!first) { if (mine === change) seen = {}; return; }
        execFile(first.command, first.args, { ...LIMIT, env: env() }, (error, stdout) => {
          if (mine !== change) return;
          if (error) next(rest); else seen = { stamp: stdout };
        });
      };
      next(stamps());
    }, SETTLED);
    timer.unref();
  };
  host.writeToRegister = (text, source) => { write(text, source); changed(); };
  editor.setRegister = text => { keep(text); changed(); };
  editor.setClipboardReadFn(() => {
    if (own && (!seen || ask(stamps()) === seen.stamp)) return editor.getRegister();
    return ask(reads()) || null; // nothing, or no text: pi-vim then uses its register
  });
}
