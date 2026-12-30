/** What the checkout looked like when the lead last started working, so both panes can tell what changed since. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export class Turns {
  /** Files that differ from the mark. Unknown until a run has ended. */
  changed?: number;

  constructor(private ctx: ExtensionContext, private redraw: () => void) {}

  /** Before a run's first request. Pi waits for this, so it must be quick and may never fail the run. */
  async mark() {}

  /** Once the run has ended. */
  async compare() {}

  close() {}
}
