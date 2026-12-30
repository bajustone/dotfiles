/** What the checkout looked like when you last asked for something, so both panes can tell what changed since. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export class Turns {
  /** Files that differ from the mark. Unknown while the lead works, and before the first message. */
  changed?: number;

  constructor(private ctx: ExtensionContext, private redraw: () => void) {}

  /** Before the run that a message of yours starts. Pi waits for this, so it must be quick and may never fail the run. */
  async mark() {}

  /** Once the run has ended. */
  async compare() {}

  close() {}

  get note() { return this.changed ? this.changed + (this.changed === 1 ? " file changed" : " files changed") : ""; }
}
