/** What the checkout looked like when you last asked for something, so both panes can tell what changed since. */
import { type ChildProcess, execFile } from "node:child_process";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const WAIT = 1500;

export class Turns {
  /** Files that differ from the mark. Unknown while the lead works, and before the first message. */
  changed?: number;
  private child?: ChildProcess;
  private closed = false;

  constructor(private ctx: ExtensionContext, private redraw: () => void) { void this.compare(); }

  /** Before the run that a message of yours starts. Pi waits for this, so it must be quick and may never fail the run. */
  async mark() {
    this.changed = undefined;
    // A helper that is late drops the earlier mark and gives up by itself, so stop waiting for it, but let it.
    const until = (Date.now() + WAIT) / 1000;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.run(["mark", String(until)], WAIT * 4), new Promise(resolve => { timer = setTimeout(resolve, WAIT); })]);
    clearTimeout(timer);
  }

  /** Once the run has ended, and when Pi opens. */
  async compare() {
    const out = await this.run(["count"], 20000);
    if (out === undefined || !/^\d+\n$/.test(out)) return;
    this.changed = Number(out);
    this.redraw();
  }

  close() {
    this.closed = true;
    this.child?.kill();
  }

  /** One helper at a time; a newer one makes the answer of the last worthless. */
  private run(args: string[], timeout: number) {
    return new Promise<string | undefined>(resolve => {
      if (this.closed) return resolve(undefined);
      this.child?.kill();
      try {
        const child: ChildProcess = execFile("python3", ["-B", __dirname + "/turns.py", ...args],
          { cwd: this.ctx.cwd, encoding: "utf8", timeout },
          (error, out) => resolve(error || this.closed || this.child !== child ? undefined : out));
        this.child = child;
      } catch { resolve(undefined); }
    });
  }

  get note() { return this.changed ? this.changed + (this.changed === 1 ? " file changed" : " files changed") : ""; }
}
