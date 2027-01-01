/**
 * Steps that Pi proposes for the plan. They wait in one private file until the user reads them in Neovim,
 * which alone writes the plan. What makes a step usable is checked here, while Pi can still correct it.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { planFolder } from "./keep.ts";

type Step = { title: string; result: string; done_when: string; not_included?: string; notes?: string };
type Proposal = { title: string; objective: string; steps: Step[]; later?: string[]; undecided?: string[]; replaces?: string };

const MOST = 10;
const unprintable = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g;
// Words that leave the check to whoever reads it.
const VAGUE = /\b(tbd|todo|etc|and so on|as needed|if necessary|works? (?:as expected|as intended|correctly|properly|fine|well))\b/i;
const row = (text: string | undefined) => (text ?? "").replace(unprintable, " ").replace(/ {2,}/g, " ").trim();

function checked(p: Proposal): Proposal {
  const wrong: string[] = [];
  const say = (where: string, text: string | undefined, most: number, label?: RegExp) => {
    const said = row(text).replace(label ?? /^$/, "");
    if (!said) wrong.push(where + " is empty");
    else if (said.length > most) wrong.push(where + " is longer than " + most + " characters; if it says several things, split it");
    return said;
  };
  const title = say("title", p.title, 80, /^#+ */), objective = say("objective", p.objective, 400, /^objective: */i);
  if (!p.steps.length) wrong.push("there are no steps");
  if (p.steps.length > MOST) wrong.push("there are " + p.steps.length + " steps; propose the next phase only, at most " + MOST + ", and give the rest a line each in later");
  const names = new Set<string>();
  const steps = p.steps.map((step, i) => {
    const at = "step " + (i + 1) + " ";
    const name = say(at + "title", step.title, 80, /^#* *(?:\d[\d.]* +)?/);
    if (names.has(name.toLowerCase())) wrong.push(at + "has the same title as another step");
    names.add(name.toLowerCase());
    const result = say(at + "result", step.result, 160, /^result: */i), done = say(at + "done_when", step.done_when, 240, /^done when: */i);
    for (const [field, text] of [["result", result], ["done_when", done]]) {
      const vague = VAGUE.exec(text)?.[0];
      if (vague) wrong.push(at + field + " says “" + vague + "”; say what exactly");
    }
    const extra = (field: "not_included" | "notes", most: number, label: RegExp) =>
      row(step[field]) ? { [field]: say(at + field, step[field], most, label) } : {};
    return { title: name, result, done_when: done, ...extra("not_included", 240, /^not included: */i), ...extra("notes", 500, /^notes: */i) };
  });
  const list = (texts: string[] | undefined) => (texts ?? []).map(text => row(text).replace(/^[-*] +/, "").slice(0, 300)).filter(Boolean).slice(0, 30);
  if (p.replaces !== undefined && !/^\d[\d.]{0,31}$/.test(p.replaces)) wrong.push("replaces must be the number of one step, such as 1.3");
  if (wrong.length) throw new Error("Not proposed. Correct this and call plan_propose again:\n- " + wrong.join("\n- "));
  return { title, objective, steps, later: list(p.later), undecided: list(p.undecided), replaces: p.replaces?.replace(/\.+$/, "") };
}

/** open: why an interview does not allow steps yet. fresh: forget it. resume: open what was interrupted. */
export function proposal(pi: ExtensionAPI, open: () => string | undefined, fresh: () => void, resume: () => boolean) {
  pi.on("session_start", (_event, ctx) => {
    const dir = planFolder(ctx);
    if (!dir) return;
    const file = join(dir, "plan-proposal.json");
    pi.registerTool({
      name: "plan_propose",
      label: "Plan proposal",
      description: "Propose small steps for the user's shared plan in Neovim. Read the source-first-plan skill first: it says how to ask and how to split. "
        + "The user accepts or declines them there. Nothing is started.",
      parameters: Type.Object({
        title: Type.String(),
        objective: Type.String({ description: "What it is for and what limits it, in one or two sentences, at most 400 characters. Goes along with every step" }),
        steps: Type.Array(Type.Object({
          title: Type.String({ description: "Without a number" }),
          result: Type.String({ description: "One short sentence: one thing the user can then do or see. At most 160 characters" }),
          done_when: Type.String({ description: "The one check that says yes or no. At most 240 characters" }),
          not_included: Type.Optional(Type.String()),
          notes: Type.Optional(Type.String({ description: "Files, names and decisions that the work needs. At most 500 characters" })),
        }), { description: "The next phase only, at most " + MOST }),
        later: Type.Optional(Type.Array(Type.String(), { description: "One line for each later phase" })),
        undecided: Type.Optional(Type.Array(Type.String(), { description: "Open questions that can wait" })),
        replaces: Type.Optional(Type.String({ description: "The number of a step that is too big, to put these in its place" })),
      }),
      executionMode: "sequential",
      renderCall: args => new Text("plan_propose " + (args.title ?? "") + (Array.isArray(args.steps) ? " · " + args.steps.length + " steps" : ""), 0, 0),
      async execute(_id, args) {
        const early = open();
        if (early) throw new Error(early);
        const said = checked(args);
        try {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          writeFileSync(file + ".new", JSON.stringify({ version: 1, id: randomBytes(4).toString("hex"), ...said }), { mode: 0o600 });
          renameSync(file + ".new", file);
        } catch { throw new Error("The proposal could not be stored. Show the steps in your reply."); }
        fresh(); // the interview is complete
        const n = said.steps.length + (said.steps.length === 1 ? " step" : " steps");
        const where = !existsSync(join(dir, "plan.md")) ? "" : said.replaces ? " They would take the place of step " + said.replaces + "."
          : " The task has a plan already: they would be added after its last step.";
        return { content: [{ type: "text", text: "Proposed " + n + "." + where
          + " Tell the user to read them in Neovim with Space pn. Do not start on a step: the user hands them over one at a time." }], details: undefined };
      },
    });
  });
  pi.registerCommand("steps", {
    description: "Plan something big as small steps; say what, or nothing to use this conversation",
    handler: async (args, ctx) => {
      if (!planFolder(ctx)) return ctx.ui.notify("The plan needs a Source First task window.", "warning");
      if (!ctx.isIdle()) return ctx.ui.notify("Pi is working. Wait, or stop it with F8.", "warning");
      if (!args.trim() && resume()) return;
      fresh();
      const what = args.trim() || "Plan what we discussed in this conversation.";
      pi.sendUserMessage("/skill:source-first-plan " + what, { expandPromptTemplates: true });
    },
  });
}
