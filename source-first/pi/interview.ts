/**
 * The questions that Pi asks before it proposes steps. One question at a time stands above the prompt. A new
 * question takes no key and has nothing chosen: a key chooses, and only Enter answers. The editor keeps the focus,
 * so the draft, its cursor and its undo are never touched.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, decodePrintableKey, Input, matchesKey, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { interviewFile, planFolder } from "./keep.ts";
import { badge, binding, clean, EDGES, fill, route, sides, surfaces, tail } from "./modal.ts";

type Fact = { at: string; says: string };
type Option = { label: string; means: string; short?: string };
type Question = {
  id: string; topic: string; question: string; why: string; facts: Fact[]; several?: boolean; options: Option[];
  suggest?: { options: number[]; because: string }; depends_on?: string[];
};
type Verdict = { id: string; verdict: "keep" | "not_needed" };
type Decision = { topic: string; what: string; why: string };
type Summary = { decided: Decision[]; later: string[]; undecided: string[] };
type Kind = "options" | "words" | "you";
export type Answer = { id: string; topic: string; question: string; kind: Kind; options?: number[]; said: string; short: string; note?: string };
/** What is chosen for a question, but not answered yet. */
type Choice = { at?: number | "o" | "d" | "e"; marks: Set<number>; words: string; note: string };
/** What Pi waits for: answers to questions, or your word on the summary. */
type Round = { questions: Question[]; summary?: Summary; end: (text: string, brief: string) => void };
/** An open interview on disk, for after a reload or a crash. */
type Saved = {
  version: 1; at: number; asked: Question[]; answers: Answer[]; doubts: [string, "check" | "no"][]; order: string[]; next: string[];
  choices: [string, Omit<Choice, "marks"> & { marks: number[] }][]; round?: { ids: string[]; summary?: Summary }; here?: string; missing: string; accepted: boolean;
};
const words = (list: unknown, ...keys: string[]) => Array.isArray(list) && list.every(item => keys.every(key => typeof item?.[key] === "string"));
/** What the panel draws must be there: a file can be damaged, and a fault while drawing would end Pi. */
function sound(s: Saved) {
  const ids = new Set(s?.version === 1 && words(s.asked, "id", "topic", "question", "why") ? s.asked.map(q => q.id) : []);
  const known = (list: unknown): list is string[] => Array.isArray(list) && list.every(id => ids.has(id));
  return (ids.size > 0 || !!s?.round?.summary) && Number.isFinite(s.at) && typeof s.missing === "string" && known(s.order) && Array.isArray(s.next) && s.next.every(t => typeof t === "string")
    && s.asked.every(q => words(q.options, "label", "means") && q.options.length > 1 && words(q.facts, "at", "says")
      && (!q.suggest || Array.isArray(q.suggest.options) && q.suggest.options.every(n => q.options[n - 1]) && typeof q.suggest.because === "string")
      && (!q.depends_on || Array.isArray(q.depends_on)))
    && words(s.answers, "id", "topic", "question", "said", "short") && known(s.answers.map(a => a.id)) && Array.isArray(s.doubts) && known(s.doubts.map(d => d?.[0]))
    && Array.isArray(s.choices) && s.choices.every(c => ids.has(c?.[0]) && Array.isArray(c[1]?.marks) && typeof c[1].words === "string" && typeof c[1].note === "string")
    && (s.here === undefined || ids.has(s.here))
    && (!s.round || known(s.round.ids) && (s.round.summary
      ? words(s.round.summary.decided, "topic", "what", "why") && [s.round.summary.later, s.round.summary.undecided].every(l => Array.isArray(l) && l.every(t => typeof t === "string"))
      : s.round.ids.length > 0 && s.here !== undefined));
}

const unprintable = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g;
const row = (text: unknown) => typeof text === "string" ? text.replace(unprintable, " ").replace(/ {2,}/g, " ").trim() : "";
const PRAISE = /\b(robust|seamless(?:ly)?|powerful|elegant|cutting-edge|world-class|best[- ]practices?|state-of-the-art)\b/i;
const OTHER = /^(others?|something else|you decide|let pi decide|not sure|none of (?:these|the above)|all of (?:these|the above))\b/i;

/** The part of Simplified Technical English that can be counted. The guide has the rest. */
export function plain(text: string, most: number) {
  if (text.includes(";")) return "has a semicolon; write two sentences";
  const long = text.split(/(?<=[.?!])\s+/).map(s => s.split(/\s+/).filter(Boolean).length).find(n => n > most);
  if (long) return "has a sentence of " + long + " words; use at most " + most;
  const praise = PRAISE.exec(text)?.[0];
  return praise ? "says “" + praise + "”; say what it does instead" : undefined;
}

/**
 * Whether Pi read these lines in this conversation, and they are still the same on disk. A file name alone proves
 * neither: a list of files has it too. Returns what is wrong.
 */
export function unseen(ctx: ExtensionContext) {
  const root = realpathSync(ctx.cwd);
  // Scripts return text with escapes, and searches cut and indent it.
  const bare = (text: string) => text.replace(/[\\\s]/g, "");
  let seen: string | undefined;
  const read = () => seen ??= bare(ctx.sessionManager.getBranch().flatMap(entry => {
    if (entry.type !== "message") return [];
    const { message } = entry;
    if (message.role !== "user" && (message.role !== "toolResult" || message.isError || message.toolName.startsWith("plan_"))) return [];
    return typeof message.content === "string" ? message.content : message.content.map(part => part.type === "text" ? part.text : "").join("\n");
  }).join("\n"));
  return (at: string) => {
    const [, name, from, to] = /^([^:\x00-\x1f]+):(\d+)(?:[-–](\d+))?$/.exec(at.trim()) ?? [];
    if (!name) return "must be a file and a line, such as src/send.ts:12 or src/send.ts:12-20";
    let lines: string[];
    try {
      const path = realpathSync(resolve(root, name));
      if (!path.startsWith(root + sep)) return "is not in this checkout";
      lines = readFileSync(path, "utf8").split("\n");
    } catch { return "does not exist"; }
    const first = Number(from), last = Number(to ?? from);
    if (first < 1 || last < first || last > lines.length) return "has no line " + (first > lines.length ? first : last) + "; the file has " + lines.length;
    if (last - first > 29) return "has more than 30 lines; name the ones that show the fact";
    const said = lines.slice(first - 1, last).filter(line => (line.match(/\w/g) ?? []).length > 2);
    if (!said.length) return "has no text in that line; name the line that shows the fact";
    return said.every(line => read().includes(bare(line).slice(0, 80))) ? undefined
      : "is not in what you read, or changed since; read these lines now, then check your question";
  };
}
/** A new project has no facts yet. */
const bareProject = (ctx: ExtensionContext) => { try { return !readdirSync(ctx.cwd).some(name => name !== ".git"); } catch { return false; } };

/** Checks texts that the user reads, and collects every fault, so that Pi can correct all of them at once. */
function reader(wrong: string[]) {
  return (where: string, text: unknown, most: number, words: number) => {
    const said = row(text);
    if (!said) wrong.push(where + " is empty");
    else if (said.length > most) wrong.push(where + " is longer than " + most + " characters");
    const fault = said && plain(said, words);
    if (fault) wrong.push(where + " " + fault);
    return said;
  };
}

function checked(questions: Question[], verdicts: Verdict[], asked: Interview, ctx: ExtensionContext) {
  const problem = unseen(ctx);
  const wrong = asked.unsettled(verdicts, questions.map(q => q.id));
  const say = reader(wrong);
  if (!questions.length || questions.length > 3) wrong.push("ask 1 to 3 questions at a time");
  const ids = new Set<string>();
  const out = questions.map((q, i): Question => {
    const at = "question " + (i + 1) + " ";
    if (!/^[a-z0-9-]{1,24}$/.test(q.id)) wrong.push(at + "id must have 1 to 24 of a-z, 0-9 and -");
    if (ids.has(q.id)) wrong.push(at + "has the same id as another question");
    ids.add(q.id);
    const question = say(at + "question", q.question, 90, 20);
    if ((question.match(/\?/g) ?? []).length !== 1) wrong.push(at + "must ask one thing, with one question mark");
    if (q.options.length < 2 || q.options.length > 4) wrong.push(at + "needs 2 to 4 options");
    const labels = new Set<string>();
    const options = q.options.map((o, n) => {
      const label = say(at + "option " + (n + 1) + " label", o.label, 40, 20);
      if (labels.has(label.toLowerCase())) wrong.push(at + "has two options “" + label + "”");
      labels.add(label.toLowerCase());
      if (OTHER.test(label)) wrong.push(at + "option “" + label + "” is not needed; the user can always say that");
      return { label, means: say(at + "option " + (n + 1) + " means", o.means, 90, 25), short: row(o.short).slice(0, 18) || undefined };
    });
    const facts = (q.facts ?? []).map((fact, n) => {
      const wrongPlace = problem(row(fact.at));
      if (wrongPlace) wrong.push(at + "fact " + (n + 1) + " " + row(fact.at) + " " + wrongPlace);
      return { at: row(fact.at).replace("–", "-"), says: say(at + "fact " + (n + 1) + " says", fact.says, 80, 25) };
    });
    if (!facts.length && !bareProject(ctx)) wrong.push(at + "has no facts; read the code, and name the lines that this question comes from");
    if (facts.length > 3) wrong.push(at + "has more than 3 facts; keep the ones that the question needs");
    const depends = [...new Set(q.depends_on ?? [])];
    for (const id of depends) if (!asked.answered(id) || questions.some(other => other.id === id))
      wrong.push(at + "depends_on names " + row(id).slice(0, 24) + ", which has no answer yet; name earlier answers only");
    const because = q.suggest && say(at + "suggest.because", q.suggest.because, 90, 25);
    const picks = [...new Set(q.suggest?.options ?? [])];
    if (picks.some(n => !Number.isInteger(n) || n < 1 || n > options.length)) wrong.push(at + "suggests an option that is not there");
    if (picks.length > 1 && !q.several) wrong.push(at + "suggests several options, but only one can be chosen");
    return {
      id: q.id, topic: say(at + "topic", q.topic, 12, 3), question, why: say(at + "why", q.why, 110, 25), facts, several: !!q.several, options,
      ...q.suggest && { suggest: { options: picks, because: because! } }, ...depends.length && { depends_on: depends },
    };
  });
  if (wrong.length) throw new Error("Not asked. Correct this and call plan_ask again:\n- " + wrong.join("\n- "));
  return out;
}

/** Pi's one-line input, drawn over as many rows as it needs. */
class Field extends Input {
  rows(width: number, typing: boolean, cursor: (cell: string) => string) {
    const text = this.getValue();
    const at = typing ? (this as unknown as { cursor: number }).cursor : -1;
    const out: string[] = [];
    let line = "", used = 0, offset = 0;
    // Spaces break lines, and a word that is too long breaks anywhere.
    for (const word of (text + (at >= text.length ? " " : "")).match(/\s|[^\s]+/g) ?? []) {
      if (used && used + visibleWidth(word) > width) { out.push(line); line = ""; used = 0; }
      for (const { segment } of new Intl.Segmenter().segment(word)) {
        const cells = visibleWidth(segment);
        if (used + cells > width) { out.push(line); line = ""; used = 0; }
        line += offset === at ? CURSOR_MARKER + cursor(segment) : segment;
        used += cells;
        offset += segment.length;
      }
    }
    return [...out, line];
  }
}

/** Shapes, not only colours. */
const MARKS = { done: "✓", here: "◆", open: "○", maybe: "◌", check: "?", no: "⊖" };

/**
 * A stepper, not a bar: nobody knows the total, and a bar would go back when Pi asks more. A solid line joins known
 * questions, a dashed line leads to what Pi expects to ask. What does not fit gives way: the lines, then the answers.
 */
export function stepper(marks: string[], maybe: number, room: number) {
  const all = marks.join(""), ahead = maybe ? "┄" + "◌".repeat(maybe) : "";
  const fold = all.replace(/[✓⊖]{3,}/g, run => run.includes("✓") ? "✓" + run.replaceAll("⊖", "").length : run);
  const forms = [marks.join("━━") + "┄┄◌".repeat(maybe), marks.join("━") + "┄◌".repeat(maybe)];
  if (!/[✓⊖]{6,}/.test(all)) forms.push(all + ahead); // more than five marks are not counted at a glance
  forms.push(fold + ahead, fold);
  return forms.find(form => [...form].length <= room) ?? fold;
}
/** Places and texts of the facts, in two columns. If one does not fit in a row, all places become short. */
export function factRows(facts: Fact[], inner: number) {
  const names = factNames(facts);
  let places = facts.map(f => f.at), size = Math.max(0, ...places.map(visibleWidth));
  if (facts.some(f => size + 2 + visibleWidth(f.says) > inner)) {
    const most = Math.max(16, Math.floor(inner * 0.4));
    places = places.map((at, i) => tail(names[i] === at ? at : "…/" + names[i], most));
    size = Math.max(...places.map(visibleWidth));
  }
  return facts.flatMap((f, i) => wrapTextWithAnsi(f.says, Math.max(8, inner - size - 2))
    .map((text, n) => [(n ? "" : places[i]) + " ".repeat(size - (n ? 0 : visibleWidth(places[i]))), text] as const));
}
/** Only the places, in one row. */
export function factPlaces(facts: Fact[], inner: number) {
  const names = factNames(facts);
  for (let n = names.length; n > 0; n--) {
    const text = [...names.slice(0, n), ...(n < names.length ? [names.length - n + " more"] : [])].join(" · ");
    if (visibleWidth(text) <= inner) return text;
  }
  return tail(names[0], inner);
}
/** The file name and the line. Two files with the same name keep one folder. */
function factNames(facts: Fact[]) {
  const file = (at: string) => at.replace(/:[\d-]+$/, "");
  const last = (at: string) => at.slice(at.lastIndexOf("/") + 1);
  return facts.map(({ at }) => facts.some(o => file(o.at) !== file(at) && last(file(o.at)) === last(file(at))) ? at.split("/").slice(-2).join("/") : last(at));
}
const blankChoice = (): Choice => ({ marks: new Set(), words: "", note: "" });

export class Interview {
  /** The keys go to the panel, not to the prompt. */
  active = false;
  private folded = false;
  private round?: Round;
  private here?: string; // the question that is shown, of this round or an earlier one
  private readonly asked = new Map<string, Question>();
  private readonly answers = new Map<string, Answer>();
  /** Answers that Pi must check after a change, and those that are not needed any more. */
  private readonly doubts = new Map<string, "check" | "no">();
  private changed?: string;
  private order: string[] = []; // of all questions, as Pi first asked them
  private readonly choices = new Map<string, Choice>();
  private picked?: string; // in the summary: an answer, a decision, p or o
  private missing = ""; // what you wrote about the summary
  private accepted = false;
  private typing?: "words" | "note" | "missing";
  private field = new Field();
  private note = ""; // said once, on the last line
  private next: string[] = [];
  private explained?: { id: string; what: string }; // Pi explains it in the chat, then asks again
  private before = ""; // what was explained last
  private explanation = ""; // what Pi wrote, while its question is open
  private back = 0; // when a question returned with your choice

  /** No run waits for this round: Pi stopped or was closed. Your last answer goes as a message, which starts Pi again. */
  private detached = false;
  private pending?: Omit<Round, "end">; // what Pi must ask again after an explanation
  private due = false; // a summary was shown, so you must accept one
  private stopped = false; // with F8, until you open it
  private since = ""; // why it is detached, in words
  private old = new Set<string>(); // places whose text changed while the question waited
  private file?: string;
  private began = 0;
  private stored = "";
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private ctx: ExtensionContext, private redraw: () => void, private waits: (waiting: boolean, kept?: boolean) => void,
              private send: (text: string) => void) { this.file = interviewFile(ctx); }

  /** A run of Pi waits for you now. */
  get holds() { return !!this.round && !this.detached; }

  /** Soon, so that typing does not write at every key. */
  private save() {
    if (this.closed || !this.file) return;
    this.timer ??= setTimeout(() => this.flush(), 300);
    this.timer.unref?.();
  }
  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { file } = this;
    if (!file || this.closed) return;
    try {
      // Discarding the plan in Neovim removed it. It must not come back.
      if (this.stored && !existsSync(file)) return void (this.file = undefined);
      const round = this.round ?? this.pending;
      if (!this.order.length && !round || this.accepted && !round) {
        if (this.stored) rmSync(file, { force: true });
        this.stored = "";
        return;
      }
      const text = this.typing && row(this.field.getValue());
      const saved: Saved = {
        version: 1, at: this.began, asked: [...this.asked.values()].filter(q => this.order.includes(q.id)), answers: [...this.answers.values()].filter(a => this.order.includes(a.id)),
        doubts: [...this.doubts].filter(([id]) => this.order.includes(id)), order: this.order, next: this.next,
        choices: [...this.choices].filter(([id]) => this.order.includes(id)).map(([id, c]) => [id, {
          ...c, marks: [...c.marks], ...id === this.here && this.typing && this.typing !== "missing" && { [this.typing]: text },
        }]),
        round: round && { ids: round.questions.map(q => q.id), summary: round.summary }, here: this.here,
        missing: this.typing === "missing" ? text! : this.missing, accepted: this.accepted,
      };
      const now = JSON.stringify(saved);
      if (now === this.stored) return;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file + ".new", now, { mode: 0o600 });
      renameSync(file + ".new", file);
      this.stored = now;
    } catch { /* never hold up Pi */ }
  }

  /** What was open when this conversation was closed, also after a crash. Nothing is sent. */
  restore() {
    const { file } = this;
    if (!file) return;
    try {
      const text = readFileSync(file, "utf8"), saved = JSON.parse(text) as Saved;
      if (!sound(saved)) throw Error();
      this.stored = text;
      for (const q of saved.asked) this.asked.set(q.id, q);
      for (const a of saved.answers) this.answers.set(a.id, a);
      for (const [id, doubt] of saved.doubts) this.doubts.set(id, doubt);
      for (const [id, c] of saved.choices) this.choices.set(id, { ...c, marks: new Set(c.marks) });
      Object.assign(this, { order: saved.order, next: saved.next, here: saved.here, missing: saved.missing, accepted: saved.accepted, began: saved.at });
      if (!saved.round) return;
      this.due = !!saved.round.summary;
      const then = new Date(saved.at), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(saved.at).setHours(0, 0, 0, 0)) / 86_400_000);
      const day = days < 1 ? then.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : days === 1 ? "yesterday" : then.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
      const problem = unseen(this.ctx);
      for (const { at } of saved.round.ids.flatMap(id => this.asked.get(id)!.facts)) if (problem(at)) this.old.add(at);
      this.detach({ questions: saved.round.ids.map(id => this.asked.get(id)!), summary: saved.round.summary }, "These questions are from " + day + ".");
      this.waits(true, true);
      this.redraw();
    } catch {
      if (existsSync(file)) { try { rmSync(file, { force: true }); } catch { /* it is not read again in this run */ } }
      this.detached = false;
      this.round = undefined;
      this.reset();
    }
  }

  private detach(round: Omit<Round, "end">, since: string) {
    this.detached = true;
    this.since = since;
    this.round = { ...round, end: text => this.send("Planning questions, answered after an interruption.\n" + text
      + (this.old.size ? "\nThese lines changed while the question waited: " + [...this.old].join(", ") + ". Read them again." : "")) };
  }

  /** F8: the run ends, and the questions stay in one row. */
  private halt() {
    const round = this.round;
    if (!round || this.closed) return this.finish("The questions were interrupted. The panel keeps them. The answers can come in a later message.");
    this.keepText();
    this.typing = undefined;
    this.detach(round, "Pi stopped.");
    this.active = false;
    this.folded = this.stopped = true;
    round.end("The user stopped Pi. The questions stay open in the panel. The answers can come in a later message.", "Stopped");
    this.waits(false);
    this.save();
    this.redraw();
  }

  /** You sent a message instead of an answer. What Pi must know with it, once. */
  dropped() {
    if (!this.round || !this.detached) return;
    let said = "";
    this.round.end = text => { said = text; };
    this.finish("The planning questions were interrupted, and the user now sent a message. Do what the message says. "
      + "Only if it continues the planning, " + (this.round.summary ? "call plan_summary again." : "ask the unanswered questions again with the same ids."));
    return said;
  }

  /** Another branch is another conversation. */
  branched() {
    if (!this.order.length && !this.round || this.holds) return false;
    this.round = undefined;
    this.detached = false;
    this.waits(false);
    this.reset();
    return true;
  }

  /** Pi waits for an answer. */
  get waiting() { return !!this.round; }
  get shown() { return this.waiting || this.active; }
  private get question() { return this.round && this.here !== undefined ? this.asked.get(this.here) : undefined; }
  private get choice() {
    const { id } = this.question!;
    if (!this.choices.has(id)) this.choices.set(id, blankChoice());
    return this.choices.get(id)!;
  }

  answered(id: string) { return this.answers.has(id) && this.doubts.get(id) !== "no"; }
  /** Of an earlier round, so Pi knows this answer already. */
  private earlier(q: Question) { return !this.round?.questions.some(({ id }) => id === q.id); }

  /** After a change, Pi must say of each doubtful answer what becomes of it. */
  unsettled(verdicts: Verdict[], again: string[] = []) {
    const left = [...this.doubts].filter(([id, doubt]) => doubt === "check" && !again.includes(id) && !verdicts.some(v => v.id === id)).map(([id]) => id);
    return left.length ? ["check " + left.join(", ") + " after the change: put each one in checked, as keep or not_needed, or ask it again"] : [];
  }

  /** Why steps cannot be proposed yet. */
  get open() {
    return (this.order.length || this.due) && !this.accepted
      ? "Not proposed. The user has not accepted a summary of this interview. Call plan_summary first." : undefined;
  }

  /** What Pi left to itself, which the summary must show. */
  left(gone: string[]) { return this.valid.filter(a => a.kind === "you" && !gone.includes(a.id)).map(a => a.topic); }
  private get valid() { return this.order.flatMap(id => this.answered(id) ? this.answers.get(id)! : []); }

  private wait(questions: Question[], verdicts: Verdict[], next: string[], summary: Summary | undefined, signal?: AbortSignal) {
    if (this.holds) throw new Error("A question already waits for the user. Wait for the answer.");
    return new Promise<{ text: string; brief: string }>(resolve => {
      const stop = () => this.halt();
      this.detached = this.stopped = false;
      this.old.clear();
      this.began = Date.now();
      this.pending = undefined;
      this.due ||= !!summary;
      this.round = { questions, summary, end: (text, brief) => { signal?.removeEventListener("abort", stop); resolve({ text, brief }); } };
      this.next = next;
      this.accepted = false;
      this.changed = undefined;
      for (const { id, verdict } of verdicts) if (this.doubts.has(id)) verdict === "keep" ? this.doubts.delete(id) : this.doubts.set(id, "no");
      this.order = this.order.filter(id => this.answers.has(id) || questions.some(q => q.id === id));
      const labels = (q?: Question) => q?.options.map(o => o.label).join("\n");
      for (const q of questions) {
        const { id } = q;
        // What you chose stays when Pi asks the same question again, after an explanation or a message. An answer
        // that you opened to have it explained stays too.
        if (labels(this.asked.get(id)) !== labels(q) || !this.explained && this.answers.has(id)) {
          this.answers.delete(id);
          this.choices.delete(id);
        } else if (this.choices.get(id)?.at !== undefined || this.choices.get(id)?.marks.size) this.back = Date.now();
        this.doubts.delete(id);
        this.asked.set(id, q);
        if (!this.order.includes(id)) this.order.push(id);
      }
      const back = this.explained && this.order.includes(this.explained.id) ? this.explained.id : undefined;
      if (back) this.back = Date.now();
      this.here = back ?? (questions.find(q => !this.answers.has(q.id)) ?? questions[0])?.id;
      this.explanation = this.explained ? this.lastSaid() : "";
      this.explained = undefined;
      this.typing = undefined;
      this.picked = undefined;
      this.folded = false;
      this.note = "";
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted) return stop();
      this.waits(true);
      this.flush();
      this.redraw();
    });
  }
  ask(questions: Question[], verdicts: Verdict[], next: string[], signal?: AbortSignal) { return this.wait(questions, verdicts, next, undefined, signal); }
  summarize(summary: Summary, verdicts: Verdict[], signal?: AbortSignal) { return this.wait([], verdicts, [], summary, signal); }

  /** An answer, in words for Pi. */
  private told(a: Answer) {
    const q = this.asked.get(a.id)!;
    return (a.kind === "you"
      ? "The user lets you decide. " + (q.suggest?.options.length ? "You suggested: " + q.suggest.options.map(n => q.options[n - 1].label).join(", ") + ". " : "")
        + "Put your decision in decided when you call plan_summary."
      : a.kind === "words" ? "The user wrote: “" + a.said + "”. If this is a question, reply in the chat first. Then ask the question again with the same id."
      : a.said) + (a.note ? "\n  Note: " + a.note : "");
  }

  private finish(why = "", brief = "") {
    const round = this.round;
    if (!round) return;
    this.keepText();
    this.typing = undefined;
    this.round = undefined;
    this.detached = this.stopped = false;
    const now = round.questions.flatMap(q => this.answers.get(q.id) ?? []);
    const open = round.questions.filter(q => !this.answers.has(q.id)).map(q => q.id);
    const lines = now.map(a => "- " + a.id + " (" + a.question + "): " + this.told(a));
    round.end([why, lines.length ? "Answers:\n" + lines.join("\n") : "", open.length ? "Not answered: " + open.join(", ") + "." : ""]
      .filter(Boolean).join("\n"), brief || now.map(a => a.short).join(" · "));
    this.old.clear();
    this.waits(false);
    this.save();
    this.redraw();
  }

  /** You want no more questions, so Pi decides the ones that are open. */
  private end() {
    const open = this.unanswered;
    this.finish("The user ended the questions. Decide all other questions. Do not ask more. Then call plan_summary, with each decision in decided.", "End the questions");
    for (const { id, topic, question } of open) this.answers.set(id, { id, topic, question, kind: "you", said: "Let Pi decide", short: "Pi decides" });
  }

  /** Answers that build on this one, also through others. */
  private dependents(id: string) {
    const found = new Set<string>();
    const follow = (from: string) => {
      for (const other of this.order) if (other !== id && !found.has(other) && this.answered(other) && this.asked.get(other)?.depends_on?.includes(from)) {
        found.add(other);
        follow(other);
      }
    };
    follow(id);
    return [...found];
  }

  /** Another answer to a question of an earlier round. Nothing is dropped here: Pi says what still fits. */
  private change(answer: Answer) {
    const { id } = answer;
    const check = this.dependents(id);
    const later = this.order.slice(this.order.indexOf(id) + 1).filter(other => this.answered(other) && !check.includes(other));
    const open = this.unanswered.length > 0;
    this.answers.set(id, answer);
    this.doubts.delete(id);
    for (const other of check) this.doubts.set(other, "check");
    this.changed = id;
    this.finish(["The user changed " + id + " (" + answer.question + ") to: " + this.told(answer),
      check.length ? "Check these answers, because they depend on it: " + check.join(", ") + ". Put each one in checked, or ask it again." : "",
      later.length ? "These answers came later: " + later.join(", ") + ". If one does not fit now, ask it again." : "",
      open ? "The panel removed the unanswered questions. Ask only those that you still need." : "",
      "Read what the change affects in the source before you continue."].filter(Boolean).join("\n"), answer.topic + ": " + answer.short);
    this.order = this.order.filter(other => this.answers.has(other));
  }

  /** Pi's latest words in the chat. */
  private lastSaid() {
    const last = this.ctx.sessionManager.getBranch().findLast(e => e.type === "message" && e.message.role === "assistant");
    if (last?.type !== "message" || last.message.role !== "assistant") return "";
    return last.message.content.map(part => part.type === "text" ? part.text : "").join("\n").trim();
  }

  /** More about the chosen option, or about the question. It answers nothing. */
  private explain() {
    const q = this.question!, { at } = this.choice;
    const option = typeof at === "number" ? q.options[at - 1] : undefined;
    this.pending = { questions: this.round!.questions, summary: this.round!.summary };
    this.explained = { id: q.id, what: option ? "option " + at : "the question" };
    const now = q.id + " " + this.explained.what, twice = now === this.before;
    this.before = now;
    this.finish("The user wants to know more about " + (option ? "option " + at + " (" + option.label + ") of the question “" : "the question “") + q.question
      + "”. This is not an answer. Explain it in the chat in at most 120 words, in simple technical English. "
      + (option ? "Say what changes for the user. Give an example from this code, with file and line. Say what it costs. Say when to choose it, and when not."
        : "Say why you ask, what depends on the answer, and how the options differ. Give an example from this code, with file and line.")
      + (twice ? " You explained it before, and it was not clear. Explain it in a different way." : " Do not repeat the texts of the panel.")
      + " Read more of the source first if you need it. Then call " + (this.round!.summary ? "plan_summary again with the same content."
        : "plan_ask again with the same ids, texts and options for: " + (this.unanswered.map(other => other.id).join(", ") || q.id) + "."), "Explain " + this.explained.what);
  }

  /** The user sent a message instead. It is delivered only when the tool has returned. */
  interrupted() {
    if (this.holds) this.finish("The user sent a message. Reply to it first. Then " + (this.round!.summary ? "call plan_summary again, or ask more with plan_ask."
      : "ask the unanswered questions again with the same ids."), "You sent a message");
  }

  /** A new interview counts from zero. */
  reset() {
    if (this.holds) return;
    if (this.round) this.waits(false);
    this.round = undefined;
    this.detached = this.stopped = this.due = false;
    this.pending = undefined;
    this.old.clear();
    this.answers.clear();
    this.order = [];
    this.choices.clear();
    this.asked.clear();
    this.doubts.clear();
    this.changed = this.here = this.picked = undefined;
    this.missing = "";
    this.accepted = false;
    this.next = [];
    this.active = false;
    this.flush();
    this.file ??= interviewFile(this.ctx);
  }

  /** Pi has stopped, so nothing more follows. */
  settle() {
    if (this.round) return;
    // You stopped the explanation, or Pi did not ask again. The question and your choice stay.
    if (this.pending) {
      this.detach(this.pending, "Pi stopped.");
      this.pending = undefined;
      this.folded = this.stopped = true;
    }
    this.explained = undefined;
    this.explanation = "";
    this.active = false;
    this.next = [];
    this.redraw();
  }

  close() {
    this.flush();
    this.closed = true;
    this.active = false;
    if (this.holds) this.halt();
  }

  /** From the prompt, by a key of the user only. */
  enter() {
    if (!this.waiting) return false;
    this.active = true;
    this.folded = this.stopped = false;
    // The Enter that opens it, held a moment too long, must not answer with what was chosen before.
    this.picked = undefined;
    if (this.question && (this.choice.at !== undefined || this.choice.marks.size)) this.back = Date.now();
    this.redraw();
    return true;
  }

  leave() { this.active = false; }

  private keepText() {
    if (this.typing === "missing") this.missing = row(this.field.getValue());
    else if (this.typing && this.question) this.choice[this.typing] = row(this.field.getValue());
  }

  private write(what: "words" | "note" | "missing", text = what === "missing" ? this.missing : this.choice[what]) {
    this.typing = what;
    this.field = new Field();
    this.field.setValue(text);
    this.field.focused = true;
  }

  /** Go to a question, or back to the summary. What you only tried on an answer does not stay. */
  private go(id?: string) {
    const left = this.here === undefined ? undefined : this.answers.get(this.here);
    if (left) this.choices.set(left.id, {
      at: left.kind === "you" ? "d" : left.kind === "words" ? "o" : left.options?.at(-1), marks: new Set(left.options),
      words: left.kind === "words" ? left.said : "", note: left.note ?? "",
    });
    this.here = id;
    this.explanation = "";
  }
  /** From an answer to what Pi waits for. */
  private home() { this.go(this.round?.summary ? undefined : this.unanswered[0]?.id ?? this.here); }

  private step(by: number) {
    const to = this.order[this.order.indexOf(this.here!) + by];
    if (to !== undefined) this.go(to);
  }

  /** The answer that Enter would give now. */
  private get draft(): Answer | undefined {
    const q = this.question!, c = this.choice;
    const { id, topic, question } = q;
    if (c.at === "d") return { id, topic, question, kind: "you", said: "Let Pi decide", short: "Pi decides" };
    if (c.at === "o") return c.words ? { id, topic, question, kind: "words", said: c.words, short: c.words } : undefined;
    const picks = q.several ? [...c.marks].sort() : typeof c.at === "number" ? [c.at] : [];
    if (c.at === "e" || !picks.length) return;
    const chosen = picks.map(n => q.options[n - 1]);
    return {
      id, topic, question, kind: "options", options: picks, said: chosen.map(o => o.label).join("; "),
      short: chosen.length === 1 ? chosen[0].label : chosen.map(o => o.short ?? o.label).join(", "), ...c.note && { note: c.note },
    };
  }
  private same(answer: Answer) {
    const was = this.answers.get(answer.id);
    return !!was && !this.doubts.has(answer.id) && was.kind === answer.kind && was.said === answer.said && was.note === answer.note;
  }

  private answer() {
    // The same Enter that was meant for something else must not answer with the choice that came back.
    if (Date.now() - this.back < 1000) return;
    const q = this.question!, { at } = this.choice;
    if (at === "e") return this.end();
    const answer = this.draft;
    if (!answer) return at === "o" ? this.write("words") : undefined;
    if (this.earlier(q)) return this.same(answer) ? this.home() : this.change(answer);
    this.answers.set(q.id, answer);
    const { questions } = this.round!;
    const now = questions.findIndex(({ id }) => id === q.id);
    const to = questions.find((other, i) => i > now && !this.answers.has(other.id)) ?? this.unanswered[0];
    if (to) this.go(to.id);
    else this.finish();
  }

  /** The summary: what can be chosen, from top to bottom. */
  private get items() {
    return [...this.valid.filter(a => a.kind !== "you").map(a => "a:" + a.id), ...this.round!.summary!.decided.map((_, i) => "d:" + i), "p", "o"];
  }
  /** The question behind a decision, if Pi asked one. */
  private behind(decision: Decision) { return this.valid.find(a => a.kind === "you" && a.topic.toLowerCase() === decision.topic.toLowerCase()); }

  private read(data: string) {
    const key = decodePrintableKey(data) ?? data;
    const { items } = this, { summary } = this.round!;
    const move = (by: number) => {
      const now = items.indexOf(this.picked ?? "");
      this.picked = items[now < 0 ? (by > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, now + by))];
    };
    if (key === "j" || matchesKey(data, "down")) move(1);
    else if (key === "k" || matchesKey(data, "up")) move(-1);
    else if (key === "p") this.picked = "p";
    else if (key === "o") { this.picked = "o"; this.write("missing"); }
    else if (matchesKey(data, "enter")) {
      const { picked } = this;
      if (picked === "p") {
        this.accepted = true;
        this.finish("The user accepted the summary. Call plan_propose now.", "Accepted");
      } else if (picked === "o") {
        if (!this.missing) return this.write("missing");
        const said = this.missing;
        this.missing = "";
        this.finish("The user did not accept the summary, and wrote: “" + said + "”. If this is a question, reply in the chat first. "
          + "Correct what is wrong, or ask with plan_ask. Then call plan_summary again.", said);
      } else if (picked?.startsWith("a:")) this.go(picked.slice(2));
      else if (picked) {
        const decision = summary!.decided[Number(picked.slice(2))], asked = this.behind(decision);
        if (asked) return this.go(asked.id);
        this.picked = "o";
        this.write("missing", this.missing || decision.topic + ": ");
      }
    } else if (key.length === 1) this.picked = undefined;
  }

  /** The panel's own keys. Everything is taken while it has them, so that nothing falls into the draft. */
  input(data: string) {
    if (!this.active) return false;
    this.save();
    this.note = "";
    if (this.typing) {
      if (matchesKey(data, "enter")) {
        const what = this.typing;
        this.keepText();
        this.typing = undefined;
        if (what === "words" && !this.choice.words) this.choice.at = undefined;
        if (what === "missing" && !this.missing) this.picked = undefined;
      } else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        this.keepText();
        this.typing = undefined;
      } else this.field.handleInput(data);
      this.redraw();
      return true;
    }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      if (this.looking) this.home();
      else {
        this.active = false;
        this.folded = true;
      }
    } else if (this.question) this.choose(data);
    else if (this.round) this.read(data);
    this.redraw();
    return true;
  }

  /** An answer is open, and something else waits behind it. */
  private get looking() { return this.here !== undefined && this.answers.has(this.here) && !!(this.round?.summary || this.unanswered.length); }

  private choose(data: string) {
    const q = this.question!, c = this.choice;
    const count = q.options.length;
    const key = decodePrintableKey(data) ?? data;
    const order = [...q.options.map((_, i) => i + 1), "o", "d", ...(this.earlier(q) ? [] : ["e"] as const)] as const;
    const move = (by: number) => {
      const now = c.at === undefined ? -1 : order.findIndex(item => item === c.at);
      c.at = order[now < 0 ? (by > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, now + by))];
    };
    const mark = (n: number) => { if (!c.marks.delete(n)) c.marks.add(n); };
    if (!matchesKey(data, "enter")) this.back = 0; // you are here now, so the next Enter is meant
    if (matchesKey(data, "enter")) this.answer();
    else if (key === "j" || matchesKey(data, "down")) move(1);
    else if (key === "k" || matchesKey(data, "up")) move(-1);
    else if (key === "h" || matchesKey(data, "left")) this.step(-1);
    else if (key === "l" || matchesKey(data, "right")) this.step(1);
    else if (/^[1-9]$/.test(key) && Number(key) <= count) {
      c.at = Number(key);
      if (q.several) mark(c.at);
    } else if (key === "x" && q.several && typeof c.at === "number") mark(c.at);
    else if (key === "o") { c.at = "o"; this.write("words"); }
    else if (key === "d" || key === "e" && !this.earlier(q)) c.at = key as "d" | "e";
    else if (key === "i") {
      if (q.several ? c.marks.size : typeof c.at === "number") this.write("note");
      else this.note = "Choose an option before you write a note.";
    } else if (key === "?") this.explain();
    else if (key.length === 1) c.at = undefined; // text for something else must not end in an answer
  }

  /** What Enter does now, in words. */
  private effect() {
    if (this.typing) return "keeps your text. Pi does not get it yet.";
    const q = this.question;
    if (!q) {
      const { picked } = this;
      return !picked ? undefined : picked === "p" ? "lets Pi propose the steps." : picked.startsWith("a:") ? "opens this answer."
        : picked === "o" ? this.missing ? "sends your text to Pi." : "opens the text field."
        : this.behind(this.round!.summary!.decided[Number(picked.slice(2))]) ? "opens this question." : "opens the text field.";
    }
    const c = this.choice, { draft } = this;
    if (c.at === "e") return "ends the questions.";
    if (!draft) return c.at === "o" ? "opens the text field." : undefined;
    if (this.earlier(q)) return this.same(draft) ? "keeps your answer." : "changes your answer.";
    return draft.kind === "words" ? "answers with your text." : draft.kind === "you" ? "lets Pi decide."
      : "answers with " + named(draft.options!) + (c.note ? " and your note" : "") + ".";
  }

  private get unanswered() { return this.round?.questions.filter(q => !this.answers.has(q.id)) ?? []; }

  private mark(id: string) {
    return id === this.question?.id ? MARKS.here : !this.answers.has(id) ? MARKS.open : MARKS[this.doubts.get(id) ?? "done"];
  }

  /** One mark for each question of the interview, in the order in which Pi first asked it. */
  private stepper(room: number) {
    const { theme } = this.ctx.ui;
    const marks = this.order.map(id => this.mark(id));
    return stepper(marks, this.next.length, room).replace(/[━┄]+|./gu, part => part === MARKS.here ? theme.bold(theme.fg("text", part)) : part === MARKS.check ? theme.bold(theme.fg("warning", part))
      : theme.fg(part === MARKS.done || /\d/.test(part) ? "success" : /[━┄]/.test(part) ? "dim" : "muted", part));
  }

  /** The keys for the last row. */
  keys() {
    if (this.typing) return ["Enter keep", "Ctrl-U delete all", "Esc back"];
    const q = this.question;
    if (!q) return this.round ? ["j k choose", ...(this.effect() ? [this.picked === "p" ? "Enter propose" : "Enter open"] : []), "Esc later", "Space ? keys"] : ["Esc prompt", "Space ? keys"];
    const c = this.choice;
    const picked = q.several ? c.marks.size > 0 : typeof c.at === "number";
    const choose = "1–" + q.options.length + (q.several ? " mark" : " choose");
    // The most important first. The panel itself names Enter and Esc, so they go first when there is no room.
    return ["? explain", ...(this.order.length > 1 ? ["h l question"] : []), ...(picked ? ["i note"] : ["j k move"]),
      ...(this.effect() ? ["Enter answer"] : []), choose, this.looking ? "Esc back" : "Esc later", "Space ? keys"];
  }
  get label() { return this.typing ? "INSERT" : this.question ? "CHOOSE" : "PLANNING"; }
  get writes() { return !!this.typing; }

  /** One row, while it is put aside or the pane has no room for more. */
  private strip(width: number, lit: boolean, way: string, said = "") {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const q = this.question;
    const wide = width >= 44, inside = width - 2;
    const waits = this.waiting;
    const key = !waits || said ? "" : wide ? way : way.replace(/ (open|continue)$/, "");
    const text = said || (this.stopped ? "Pi stopped" : waits ? wide ? q?.topic ?? "Summary" : "" : this.explained ? "Pi explains" + (wide ? " " + this.explained.what : "") : wide ? "Pi reads your answer" : "Pi reads");
    const title = waits && !this.stopped ? fg("warning", theme.bold("? Planning")) : fg("text", "Planning");
    // A topic always gets the room of the longest one, so that the marks keep their form when you go to another question.
    const beside = said || this.stopped ? visibleWidth(text) : waits ? (wide ? 12 : 0) : visibleWidth(text);
    const steps = this.stepper(inside - visibleWidth(title) - 4 - beside - (key ? visibleWidth(key) + 2 : 0));
    const left = title + "  " + (said ? "" : steps + "  ") + fg(waits ? "text" : "muted", text);
    return fill(lit ? "panel" : "base", " " + sides(left, waits && !said ? binding(theme, key) : "", inside), width);
  }

  /** The rows above the prompt. rows: of the pane. room: how many it may take. draft: Enter belongs to the prompt. */
  render(width: number, rows: number, room: number, lit: boolean, draft: boolean): string[] {
    if (!this.shown) return [];
    try { return this.draw(width, rows, room, lit, draft); } catch { return this.bare(width); }
  }

  /** Pi ends when a component cannot draw. A fault here must leave a question that you can still answer. */
  private bare(width: number) {
    const q = this.question;
    const lines = q ? [q.question, ...q.options.map((o, i) => (this.choice.at === i + 1 || this.choice.marks.has(i + 1) ? "> " : "  ") + (i + 1) + "  " + o.label),
      "  o  Write your own answer   d  Let Pi decide   e  End the questions"] : this.round ? ["Summary", ...this.round.summary!.decided.map(d => "  " + d.topic + "  " + d.what),
        (this.picked === "p" ? "> " : "  ") + "p  Let Pi propose the steps", "  o  Write what is missing or wrong"] : ["Planning"];
    return lines.map(line => truncateToWidth(line, width, "…", true));
  }

  private draw(width: number, rows: number, room: number, lit: boolean, draft: boolean): string[] {
    const way = draft ? "Esc Space pq" : this.stopped ? "Enter continue" : "Enter open";
    if (rows < 14) return [this.strip(width, lit, way, this.active && this.waiting ? "Make the pane larger. Ctrl-S m zooms the pane." : "")];
    if (!this.active && (this.folded || draft && rows < 24)) return this.waiting ? [this.strip(width, lit, way)] : [];
    if (!this.waiting && rows < 24) return [this.strip(width, lit, way)];
    const fit = (most: number, levels: number) => {
      let lines: string[] = [];
      for (let level = 0; level <= levels; level++) {
        lines = this.round?.summary && !this.question ? this.review(width, level, lit, draft ? "Esc Space pq open" : way, most)
          : this.panel(width, level, lit, draft ? "Esc Space pq open" : way);
        if (lines.length <= most) return lines;
      }
      return levels < 8 ? undefined : lines;
    };
    // An explanation is read above its question, so the panel leaves room for it.
    const beside = this.explanation && rows - 12 - wrapTextWithAnsi(this.explanation, Math.max(8, width - 4)).length - 1;
    const lines = beside && beside < room && fit(beside, 7) || fit(room, 8)!;
    return lines.length > room && !this.active ? [this.strip(width, lit, way)] : lines;
  }

  /** The surface that the panel and the summary are drawn on, with its first row. */
  private sheet(width: number, level: number, lit: boolean, title: string, leave: string) {
    const { theme } = this.ctx.ui;
    const on = this.active && lit;
    const paper = lit ? "panel" as const : "base" as const;
    const pad = width >= 50 ? 2 : 1;
    const inner = Math.max(1, width - 2 - 2 * pad);
    const edge = (text: string) => `\x1b[38;2;${surfaces.edge}m${text}\x1b[39m`;
    const out: string[] = [];
    const put = (text = "", chosen = false) => {
      const body = chosen ? fill("mauve", "", pad) + fill("selection", text, width - 2 - pad) : " ".repeat(pad) + text;
      const [left, right] = on ? EDGES.side.map(edge) : [" ", " "];
      out.push(fill(paper, left + fill(chosen ? "selection" : paper, body, width - 2) + right, width));
    };
    const gap = () => { if (level < 1) put(); };
    const wrap = (text: string, indent = 0, chosen = false) => {
      for (const line of wrapTextWithAnsi(text, Math.max(8, inner - indent))) put(" ".repeat(indent) + line, chosen);
    };
    const rule = ([left, line, right]: readonly string[]) => { out.push(fill(paper, on ? edge(left + line.repeat(width - 2) + right) : "", width)); };
    rule(EDGES.top);
    const key = inner < 45 ? leave.replace(/ (later|back|open|prompt)$/, "") : leave;
    put(sides(badge(theme, title, on) + " " + this.stepper(inner - title.length - 5 - visibleWidth(key)), key && binding(theme, key), inner));
    return { theme, fg: theme.fg.bind(theme), inner, out, put, gap, wrap, close: () => { rule(EDGES.bottom); return out; } };
  }

  /** The last row: what Enter does, which is never cut, and who gets it. */
  private last(does: string, more: string, inner: number) {
    const { theme } = this.ctx.ui;
    const to = theme.fg("muted", "To ") + theme.bold(theme.fg("toolTitle", route(this.ctx).lead));
    // The recipient gives way first, then the hint.
    const text = [does + more, does].find(t => visibleWidth(t) <= inner) ?? truncateToWidth(does, inner, "…");
    return visibleWidth(text) + visibleWidth(to) + 2 <= inner ? sides(text, to, inner) : text;
  }

  /**
   * Before the steps: your answers, what Pi decided, and what waits. Empty rows give way first, then what waits
   * becomes a count, then the headings, and in the end the list scrolls with the choice.
   */
  private review(width: number, level: number, lit: boolean, way: string, most: number) {
    const { theme, fg, inner, out, put, gap, wrap, close } = this.sheet(width, level, lit, "Summary", !this.active ? way : this.typing ? "Esc back" : "Esc later");
    const { decided, later, undecided } = this.round!.summary!;
    const mine = this.valid.filter(a => a.kind !== "you");
    const size = Math.max(0, ...[...mine, ...decided].map(({ topic }) => visibleWidth(topic))) + 2;
    if (this.since && this.detached && level < 2) wrap(fg("muted", this.since + " After you accept the summary, Pi continues."));
    const rows: { text: string; chosen?: boolean }[] = [];
    const heading = (text: string) => {
      if (level >= 3) return;
      if (rows.length && level < 1) rows.push({ text: "" });
      rows.push({ text: fg("muted", text) });
    };
    const entry = (item: string, topic: string, said: string, right: string, why = "") => {
      const chosen = this.picked === item;
      const room = Math.max(8, inner - 2 - size - (right ? visibleWidth(right) + 1 : 0));
      wrapTextWithAnsi(chosen ? theme.bold(fg("text", said)) : fg("text", said), room).forEach((line, i) => rows.push({
        chosen, text: sides("  " + fg("muted", i ? " ".repeat(size) : topic + " ".repeat(size - visibleWidth(topic))) + line, i ? "" : fg("muted", right), inner),
      }));
      if (chosen && why) for (const line of wrapTextWithAnsi(fg("muted", why), Math.max(8, inner - 2 - size))) rows.push({ chosen, text: " ".repeat(2 + size) + line });
    };
    if (mine.length) heading("Your answers");
    for (const a of mine) entry("a:" + a.id, a.topic, a.short, "", a.note && "Note: " + a.note);
    if (decided.length) heading("Pi decided");
    decided.forEach((d, i) => entry("d:" + i, d.topic, d.what, level >= 3 || inner < 45 ? "Pi" : this.behind(d) ? "by request" : "no question", d.why));
    if (level < 2) for (const [name, texts] of [["Later", later], ["Undecided", undecided]] as const) {
      if (texts.length) heading(name);
      for (const text of texts) for (const line of wrapTextWithAnsi(fg("text", text), Math.max(8, inner - 2))) rows.push({ text: "  " + line });
    } else {
      const counts = [later.length && later.length + " later", undecided.length && undecided.length + " undecided"].filter(Boolean).join(" · ");
      if (counts) rows.push({ text: "  " + fg("muted", counts) });
    }

    const foot = out.length;
    gap();
    const options: [string, string, string, string][] = [
      ["p", "Let Pi propose the steps", "propose", "You read the steps in Neovim. Pi does not start a step."], ["o", "Write what is missing or wrong", "write", ""],
    ];
    if (level < 4) for (const [key, text, , means] of options) {
      const chosen = this.picked === key;
      put(fg("text", key + "  ") + (chosen ? theme.bold(fg("text", text)) : fg("text", text)), chosen);
      if (chosen && means && level < 3) for (const line of wrapTextWithAnsi(fg("muted", means), Math.max(8, inner - 3))) put("   " + line, true);
    } else put(options.map(([key, , short]) => this.picked === key ? fill("selection", theme.bold(fg("text", key + " " + short)), key.length + short.length + 1)
      : binding(theme, key + " " + short)).join("   "));
    if (this.typing === "missing" || this.missing) this.writing("missing", put, inner, 3, "");
    gap();
    const effect = this.effect();
    put(this.last(effect ? fg("text", "Enter ") + fg("muted", effect) : fg("muted", "Choose an option."), "", inner));
    const end = out.splice(foot);

    const room = Math.max(3, most - foot - end.length - 1);
    if (level >= 5 && rows.length > room) {
      const at = Math.max(0, rows.findLastIndex(r => r.chosen));
      // A reason that is longer than the room is cut at its end, never at the topic.
      const top = Math.max(0, rows.findIndex(r => r.chosen));
      const from = Math.max(0, Math.min(at - room + 2, rows.length - room + 1, top));
      const cut = rows.length - room + 1;
      rows.splice(from + room - 1);
      rows.splice(0, from);
      rows.push({ text: "  " + fg("muted", "… " + cut + " more rows. Use j k.") });
    }
    gap();
    for (const { text, chosen } of rows) put(text, chosen);
    out.push(...end);
    return close();
  }

  /** What gives way first: empty rows, consequences of what is not chosen, earlier answers, reasons, rows of the letters. */
  private panel(width: number, level: number, lit: boolean, way: string) {
    const q = this.question;
    const leave = this.active ? (this.typing || q && this.looking ? "Esc back" : q ? "Esc later" : "Esc prompt") : q ? way : "";
    const { theme, fg, inner, put, gap, wrap, close } = this.sheet(width, level, lit, "Planning", leave);
    if (this.next.length && level < 5 && !this.explained) put(fg("muted", truncateToWidth("Maybe: " + this.next.join(", "), inner, "…")));

    if (this.detached && level < 5) wrap(fg("muted", this.since + " After your last answer, Pi continues."));

    // Each question is in one place: with its answer here, or in the row of topics below.
    const here = (id: string) => id === q?.id;
    const done = this.order.flatMap(id => this.answers.get(id) ?? []);
    const open = this.unanswered;
    const topics = open.length > 1 && level < 8 && !this.explained;
    if (done.length && !this.explained && (level < 4 || !q)) {
      gap();
      const size = Math.max(...done.map(a => visibleWidth(a.topic))) + 2;
      const at = done.findIndex(a => here(a.id)), last = Math.max(0, done.length - 6);
      for (const a of done.slice(at < 0 ? last : Math.min(at, last)).slice(0, 6)) {
        const mark = this.mark(a.id), doubt = this.doubts.get(a.id);
        const state = doubt === "check" ? fg("warning", "to check") : doubt ? fg("muted", "not needed") : this.changed === a.id ? fg("muted", "new") : "";
        const room = Math.max(4, inner - size - 2 - (state ? visibleWidth(state) + 1 : 0));
        put(sides(fg(here(a.id) ? "text" : doubt === "check" ? "warning" : doubt ? "muted" : "success", mark + " ")
          + fg(here(a.id) ? "text" : "muted", a.topic + " ".repeat(size - visibleWidth(a.topic))) + fg("text", truncateToWidth(a.short, room, "…")), state, inner));
      }
    } else if (topics) gap();
    if (topics) {
      const names = (all: boolean) => open.map(o => here(o.id) ? theme.bold(fg("text", MARKS.here + " " + o.topic)) : fg("muted", MARKS.open + (all ? " " + o.topic : ""))).join(all ? "   " : "  ");
      put(visibleWidth(names(true)) <= inner ? names(true) : names(false));
    }
    if (!q) {
      gap();
      wrap(fg("muted", this.explained ? "Pi explains " + this.explained.what + " in the chat. Then Pi asks " + (this.explained.what === "the question" ? "it" : "the question") + " again."
        : this.accepted ? "Pi writes the steps. You read them in Neovim with Space pn."
        : [...this.doubts.values()].includes("check") ? "Pi checks each answer with “?”. Then Pi keeps the answer, asks the question again, or marks the answer “not needed”."
        : "Pi reads your answer. Then Pi asks more questions or shows the summary."));
      return close();
    }

    const c = this.choice;
    gap();
    wrap(theme.bold(fg("text", q.question)));
    if (level < 5) wrap(fg("muted", q.why));
    const facts = q.facts.map(fact => this.old.has(fact.at) ? { ...fact, says: "? This line changed. It was: " + fact.says } : fact);
    if (level < 2) for (const [place, says] of factRows(facts, inner)) put(fg("mdLink", place) + "  " + fg("muted", says));
    const stale = q.facts.some(({ at }) => this.old.has(at));
    if (level >= 2 && level < 5 && q.facts.length) put((stale ? fg("warning", "? changed ") : "") + factPlaces(q.facts, inner - (stale ? 10 : 0)).split(" · ").map(name => fg(/ more$/.test(name) ? "muted" : "mdLink", name)).join(fg("muted", " · ")));
    gap();
    if (q.several) wrap(fg("text", "Mark each option that you want.") + (level < 5 ? fg("muted", " Use 1–" + q.options.length + " or x.") : ""));
    const answered = this.answers.get(q.id);
    q.options.forEach((option, i) => {
      const n = i + 1, chosen = c.at === n;
      const box = q.several ? fg("text", c.marks.has(n) ? "[x] " : "[ ] ") : "";
      const indent = 3 + visibleWidth(box);
      const label = chosen ? theme.bold(fg("text", option.label)) : fg("text", option.label);
      const said = answered?.options?.includes(n) ? fg("muted", "your answer") : "";
      const lines = wrapTextWithAnsi(label, Math.max(8, inner - indent - (said ? 13 : 0)));
      lines.forEach((line, at) => put(at ? " ".repeat(indent) + line : sides(fg("text", String(n)) + "  " + box + line, said, inner), chosen));
      if (level < 3 || chosen) wrap(fg("muted", option.means), indent, chosen);
      if (chosen && (this.typing === "note" || c.note)) this.writing("note", put, inner, indent, "Note: ");
    });
    if (q.several && (this.typing === "note" || c.note) && typeof c.at !== "number") this.writing("note", put, inner, 3, "Note: ");
    const builds = this.earlier(q) ? this.dependents(q.id).map(id => "“" + this.asked.get(id)!.topic + "”") : [];
    if (builds.length) {
      gap();
      wrap(fg("text", "If you change this answer, Pi checks " + builds.join(", ") + "."));
    } else if (q.suggest && (level < 6 || c.at === undefined)) {
      gap();
      const picks = q.suggest.options;
      wrap(theme.bold(fg("toolTitle", picks.length ? "Pi suggests " + named(picks) + ". " : "Pi has no suggestion. ")) + fg("muted", q.suggest.because));
    }
    gap();
    const first = (q.suggest?.options.length ? "Pi uses " + named(q.suggest.options) + "." : "Pi chooses an option.") + " The summary shows it under “Pi decided”.";
    const letters: ["o" | "d" | "e", string, string, string][] = [
      ["o", "Write your own answer or a question", "write", ""], ["d", "Let Pi decide", "let Pi decide", first],
      ["e", "End the questions", "end", "Pi decides all other questions. The summary shows each decision."],
    ];
    if (this.earlier(q)) letters.pop();
    if (level < 7) for (const [key, text, , means] of letters) {
      const chosen = c.at === key;
      put(fg("text", key + "  ") + (chosen ? theme.bold(fg("text", text)) : fg("text", text)), chosen);
      if (chosen && means) wrap(fg("muted", means), 3, true);
      if (key === "o" && (chosen && this.typing === "words" || c.words)) this.writing("words", put, inner, 3, "");
    } else {
      put(letters.map(([key, , short]) => {
        const text = key + " " + short;
        return c.at === key ? fill("selection", theme.bold(fg("text", text)), visibleWidth(text)) : binding(theme, text);
      }).join("   "));
      if (c.at === "o" && (this.typing === "words" || c.words)) this.writing("words", put, inner, 3, "");
    }
    gap();
    const effect = this.effect();
    const does = this.note ? fg("warning", this.note) : effect ? fg("text", "Enter ") + fg("muted", effect)
      : fg("muted", q.several ? "Mark an option." : "Choose an option.");
    const about = typeof c.at !== "number" ? "the question" : q.several ? "option " + c.at : "it";
    const more = this.note || this.typing || inner < 45 ? "" : " " + fg("text", "?") + fg("muted", " explains " + about + ".");
    put(this.last(does, more, inner));
    return close();
  }

  private writing(what: "words" | "note" | "missing", put: (text: string, chosen?: boolean) => void, inner: number, indent: number, before: string) {
    const { theme } = this.ctx.ui;
    const typing = this.typing === what;
    const width = Math.max(8, inner - indent);
    if (!typing) this.field.focused = false;
    const field = typing ? this.field : Object.assign(new Field(), {});
    if (!typing) field.setValue(before + (what === "missing" ? this.missing : this.choice[what]));
    for (const line of field.rows(width - 1, typing, cell => "\x1b[7m" + cell + "\x1b[27m")) {
      put(" ".repeat(indent) + fill("base", theme.fg("text", line), width), true);
    }
  }
}

const named = (picks: number[]) => (picks.length > 1 ? "options " : "option ") + list(picks);
const list = (picks: number[]) => picks.length < 2 ? String(picks[0]) : picks.slice(0, -1).join(", ") + " and " + picks.at(-1);

const VERDICTS = Type.Optional(Type.Array(Type.Object({
  id: Type.String(), verdict: StringEnum(["keep", "not_needed"] as const),
}), { description: "Only after the user changed an answer: what becomes of each answer that you must check. Ask the question again instead if the answer no longer fits" }));

export function interview(pi: ExtensionAPI, current: () => Interview | undefined) {
  pi.on("session_start", (_event, ctx) => {
    if (!planFolder(ctx)) return;
    pi.registerTool({
      name: "plan_ask",
      label: "Planning question",
      description: "Ask the user 1 to 3 questions for the plan. Read the source-first-plan skill first, and investigate the source before you ask. Write short sentences with one idea each. "
        + "Name the actor. Use one name for each thing. The user sees the progress, so do not write “question 2 of 3”. "
        + "The user can always write an answer or let you decide, so do not offer that as an option.",
      parameters: Type.Object({
        questions: Type.Array(Type.Object({
          id: Type.String({ description: "a-z, 0-9 and -. Keep it when you ask again" }),
          topic: Type.String({ description: "1 or 2 words that name the answer in a list. At most 12 characters" }),
          question: Type.String({ description: "One question about one thing. It must be clear without the chat. At most 20 words and 90 characters" }),
          why: Type.String({ description: "Say what the answer changes in the plan. At most 110 characters" }),
          facts: Type.Array(Type.Object({
            at: Type.String({ description: "File and line in this checkout, such as src/send.ts:12 or src/send.ts:12-20. You must have read these lines in this conversation" }),
            says: Type.String({ description: "What these lines show. At most 80 characters" }),
          }), { description: "1 to 3 current facts from the source that this question comes from. The user sees them" }),
          several: Type.Optional(Type.Boolean({ description: "True if more than one option can be correct" })),
          options: Type.Array(Type.Object({
            label: Type.String({ description: "Name the result, not the technique. At most 40 characters" }),
            means: Type.String({ description: "Say what the user gets. Then say what it costs or does not include. At most 90 characters" }),
            short: Type.Optional(Type.String({ description: "At most 18 characters, for a list of several answers" })),
          }), { description: "2 to 4 different results. Put the smallest first, not your suggestion" }),
          depends_on: Type.Optional(Type.Array(Type.String(), { description: "The ids of earlier answers that this question builds on. If the user changes one, the panel asks you to check this answer" })),
          suggest: Type.Optional(Type.Object({
            options: Type.Array(Type.Integer(), { description: "Numbers of your options, from 1. Empty if it is a matter of taste" }),
            because: Type.String({ description: "Give a reason from this code or this request. At most 90 characters" }),
          })),
        }), { description: "Ask only questions that do not depend on each other. Ask the other questions after the answer" }),
        checked: VERDICTS,
        next: Type.Optional(Type.Array(Type.String(), { description: "Topics of questions that you expect after this round, at most 3, 12 characters each. Leave it empty if you expect none" })),
      }),
      executionMode: "sequential",
      renderCall: args => new Text("plan_ask " + (Array.isArray(args.questions) ? args.questions.map(q => q?.topic).filter(Boolean).join(" · ") : ""), 0, 0),
      async execute(_id, args, signal, _update, ctx) {
        const asked = current();
        if (!asked) throw new Error("The question panel is not available. Ask in the chat, one question at a time.");
        const verdicts = (args.checked ?? []) as Verdict[];
        const questions = checked(args.questions as Question[], verdicts, asked, ctx);
        const { text, brief } = await asked.ask(questions, verdicts, (args.next ?? []).map(t => clean(t).slice(0, 12)).filter(Boolean).slice(0, 3), signal);
        return { content: [{ type: "text", text }], details: { brief } };
      },
    });
    pi.registerTool({
      name: "plan_summary",
      label: "Planning summary",
      description: "Show the user a summary after the questions and before plan_propose. The panel adds the user's own answers, so do not repeat them. "
        + "The user accepts the summary, changes an answer, or writes what is wrong. Write short sentences with one idea each.",
      parameters: Type.Object({
        decided: Type.Array(Type.Object({
          topic: Type.String({ description: "If the user let you decide a question, its topic, unchanged. At most 12 characters" }),
          what: Type.String({ description: "Your decision. At most 40 characters" }),
          why: Type.String({ description: "The reason, from this code or this request. At most 90 characters" }),
        }), { description: "Each decision that you made and that changes the steps, at most 8. Include decisions without a question" }),
        later: Type.Optional(Type.Array(Type.String(), { description: "Results that the user wants after this plan, at most 6, 80 characters each" })),
        undecided: Type.Optional(Type.Array(Type.String(), { description: "Questions that can wait, at most 5, 80 characters each. Write each one as a question" })),
        checked: VERDICTS,
      }),
      executionMode: "sequential",
      renderCall: args => new Text("plan_summary " + (Array.isArray(args.decided) ? args.decided.length : 0) + " by Pi", 0, 0),
      async execute(_id, args, signal) {
        const asked = current();
        if (!asked) throw new Error("The summary panel is not available. Write the summary in the chat, and ask the user to accept it.");
        const verdicts = (args.checked ?? []) as Verdict[];
        const wrong = asked.unsettled(verdicts), say = reader(wrong);
        const decided = args.decided.map((d, i) => {
          const at = "decision " + (i + 1) + " ";
          return { topic: say(at + "topic", d.topic, 12, 3), what: say(at + "what", d.what, 40, 20), why: say(at + "why", d.why, 90, 25) };
        });
        const gone = verdicts.filter(v => v.verdict === "not_needed").map(v => v.id);
        for (const topic of asked.left(gone)) if (!decided.some(d => d.topic.toLowerCase() === topic.toLowerCase()))
          wrong.push("decided does not have “" + topic + "”; the user let you decide it");
        const texts = (name: string, all: string[] | undefined, most: number) => {
          if ((all?.length ?? 0) > most) wrong.push(name + " has more than " + most + " lines");
          return (all ?? []).map((text, i) => say(name + " " + (i + 1), text, 80, 25));
        };
        if (decided.length > 8) wrong.push("decided has more than 8 decisions; keep those that change the steps");
        const later = texts("later", args.later, 6), undecided = texts("undecided", args.undecided, 5);
        undecided.forEach((text, i) => { if (text && !text.endsWith("?")) wrong.push("undecided " + (i + 1) + " must be a question"); });
        if (wrong.length) throw new Error("Not shown. Correct this and call plan_summary again:\n- " + wrong.join("\n- "));
        const { text, brief } = await asked.summarize({ decided, later, undecided }, verdicts, signal);
        return { content: [{ type: "text", text }], details: { brief } };
      },
    });
  });
  pi.on("agent_settled", () => current()?.settle());
  // Questions that no run waits for give way to what you ask now. Pi learns which answers it has.
  pi.on("before_agent_start", event => {
    const text = event.messageType === "user" ? current()?.dropped() : undefined;
    return text ? { message: { customType: "source-first-planning", content: text, display: false } } : undefined;
  });
  pi.on("session_tree", (_event, ctx) => { if (current()?.branched()) ctx.ui.notify("Branch changed; planning questions cleared.", "warning"); });
  // Work on a step has begun, so an interview that was left open must not hold up a later proposal.
  pi.on("message_start", ({ message }) => {
    if (message.role !== "user") return;
    const text = typeof message.content === "string" ? message.content : message.content.map(part => part.type === "text" ? part.text : "").join("\n");
    if (/^Plan step: [^\n]+\n[^\n]*\bhandoff [0-9a-f]{8}\b/m.test(text)) current()?.reset();
  });
}
