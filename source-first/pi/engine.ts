/** Model and effort for this lead only, chosen from the paired Neovim. */
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export type Choice = { provider?: unknown; id?: unknown; level?: unknown };
type Model = NonNullable<ExtensionContext["model"]>;
const name = (m: Model) => m.provider + "/" + m.id;

export class Engine {
  constructor(private pi: ExtensionAPI, private ctx: ExtensionContext) {}

  // Pi's own list: only models with working credentials, scoped ones first.
  choices() {
    const current = this.ctx.model;
    const scoped = this.ctx.scopedModels.map(s => s.model);
    const seen = new Set<string>();
    const models = [...(current ? [current] : []), ...scoped, ...this.ctx.modelRegistry.getAvailable()]
      .filter(m => !seen.has(name(m)) && seen.add(name(m)))
      .slice(0, 500)
      .map(m => ({ provider: m.provider, id: m.id, levels: getSupportedThinkingLevels(m) }));
    return { current: current && { provider: current.provider, id: current.id }, level: this.pi.getThinkingLevel(), models };
  }

  // Session settings only. Pi's saved defaults and other leads are untouched.
  async apply(kind: "model" | "effort", choice: Choice) {
    const wanted = choice.provider + "/" + choice.id;
    if (kind === "effort") {
      const model = this.ctx.model;
      // Levels belong to a model. It may have changed while the list was open.
      if (!model || name(model) !== wanted) return { ok: false, message: "Model changed meanwhile; choose again" };
      const level = getSupportedThinkingLevels(model).find(l => l === choice.level);
      if (!level) return { ok: false, message: "This model has no such effort level" };
      this.pi.setThinkingLevel(level);
    } else {
      const model = this.ctx.modelRegistry.getAvailable().find(m => name(m) === wanted);
      if (!model || !await this.pi.setModel(model)) return { ok: false, message: "Model unavailable; check /login in Pi" };
    }
    const now = this.ctx.model;
    // During a run, Pi uses the new setting from its next request.
    return { ok: true, message: (now ? now.id : "no model") + " · " + this.pi.getThinkingLevel()
      + (this.ctx.isIdle() ? "" : " from the next step") };
  }
}
