/**
 * The questions that Pi asks before it proposes steps. One question at a time stands above the prompt. A new
 * question takes no key and has nothing chosen: a key chooses, and only Enter answers. The editor keeps the focus,
 * so the draft, its cursor and its undo are never touched.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, decodePrintableKey, Input, matchesKey, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { planFolder } from "./keep.ts";
import { badge, binding, clean, EDGES, fill, route, sides, surfaces, tail } from "./modal.ts";

type Fact = { at: string; says: string };
type Option = { label: string; means: string; short?: string };
type Question = {
  id: string; topic: string; question: string; why: string; facts: Fact[]; several?: boolean; options: Option[];
  suggest?: { options: number[]; because: string };
};
type Kind = "options" | "words" | "you" | "enough";
export type Answer = { id: string; topic: string; question: string; kind: Kind; options?: number[]; said: string; short: string; note?: string };
/** What is chosen for a question, but not answered yet. */
type Choice = { at?: number | "o" | "d" | "e"; marks: Set<number>; words: string; note: string };
type Round = { questions: Question[]; next: string[]; end: (text: string, answers: Answer[]) => void };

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

function checked(questions: Question[], ctx: ExtensionContext) {
  const problem = unseen(ctx);
  const wrong: string[] = [];
  const say = (where: string, text: unknown, most: number, words: number) => {
    const said = row(text);
    if (!said) wrong.push(where + " is empty");
    else if (said.length > most) wrong.push(where + " is longer than " + most + " characters");
    const fault = said && plain(said, words);
    if (fault) wrong.push(where + " " + fault);
    return said;
  };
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
    const because = q.suggest && say(at + "suggest.because", q.suggest.because, 90, 25);
    const picks = [...new Set(q.suggest?.options ?? [])];
    if (picks.some(n => !Number.isInteger(n) || n < 1 || n > options.length)) wrong.push(at + "suggests an option that is not there");
    if (picks.length > 1 && !q.several) wrong.push(at + "suggests several options, but only one can be chosen");
    return {
      id: q.id, topic: say(at + "topic", q.topic, 12, 3), question, why: say(at + "why", q.why, 110, 25), facts, several: !!q.several, options,
      ...q.suggest && { suggest: { options: picks, because: because! } },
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
const MARKS = { done: "✓", here: "◆", open: "○", maybe: "◌" };

/**
 * A stepper, not a bar: nobody knows the total, and a bar would go back when Pi asks more. A solid line joins known
 * questions, a dashed line leads to what Pi expects to ask. What does not fit gives way: the lines, then the answers.
 */
export function stepper(marks: string[], maybe: number, room: number) {
  const all = marks.join(""), ahead = maybe ? "┄" + "◌".repeat(maybe) : "";
  const fold = all.replace(/✓{3,}/g, run => "✓" + run.length);
  const forms = [marks.join("━━") + "┄┄◌".repeat(maybe), marks.join("━") + "┄◌".repeat(maybe)];
  if (!/✓{6,}/.test(all)) forms.push(all + ahead); // more than five marks are not counted at a glance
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
  private at = 0; // the question of this round that is shown
  private readonly answers = new Map<string, Answer>();
  private order: string[] = []; // of all questions, as Pi first asked them
  private readonly choices = new Map<string, Choice>();
  private readonly offered = new Map<string, string>();
  private typing?: "words" | "note";
  private field = new Field();
  private note = ""; // said once, on the last line
  private next: string[] = [];
  private explained?: { id: string; what: string }; // Pi explains it in the chat, then asks again
  private before = ""; // what was explained last
  private explanation = ""; // what Pi wrote, while its question is open
  private back = 0; // when a question returned with your choice

  constructor(private ctx: ExtensionContext, private redraw: () => void, private waits: (waiting: boolean) => void) {}

  /** Pi waits for an answer. */
  get waiting() { return !!this.round; }
  get shown() { return this.waiting || this.active; }
  private get question() { return this.round?.questions[this.at]; }
  private get choice() {
    const { id } = this.question!;
    if (!this.choices.has(id)) this.choices.set(id, blankChoice());
    return this.choices.get(id)!;
  }

  ask(questions: Question[], next: string[], signal?: AbortSignal) {
    if (this.round) throw new Error("A question already waits for the user. Wait for the answer.");
    return new Promise<{ text: string; answers: Answer[] }>(resolve => {
      const stop = () => this.finish("The user stopped the questions.");
      this.round = { questions, next, end: (text, answers) => { signal?.removeEventListener("abort", stop); resolve({ text, answers }); } };
      this.next = next;
      this.order = this.order.filter(id => this.answers.has(id) || questions.some(q => q.id === id));
      for (const q of questions) {
        const { id } = q, labels = q.options.map(o => o.label).join("\n");
        // What you chose stays when Pi asks the same question again, after an explanation or a message. An answer
        // that you opened to have it explained stays too.
        const same = this.offered.get(id) === labels;
        const stays = same && (!!this.explained || !this.answers.has(id));
        if (!stays) {
          this.answers.delete(id);
          this.choices.delete(id);
        } else if (this.choices.get(id)?.at !== undefined || this.choices.get(id)?.marks.size) this.back = Date.now();
        this.offered.set(id, labels);
        if (!this.order.includes(id)) this.order.push(id);
      }
      this.at = Math.max(0, questions.findIndex(q => q.id === this.explained?.id));
      this.explanation = this.explained ? this.lastSaid() : "";
      this.explained = undefined;
      this.typing = undefined;
      this.folded = false;
      this.note = "";
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted) return stop();
      this.waits(true);
      this.redraw();
    });
  }

  private finish(why = "") {
    const round = this.round;
    if (!round) return;
    this.keepText();
    this.typing = undefined;
    this.round = undefined;
    const now = round.questions.flatMap(q => this.answers.get(q.id) ?? []);
    const open = round.questions.filter(q => !this.answers.has(q.id)).map(q => q.id);
    const lines = now.map(a => {
      const q = round.questions.find(({ id }) => id === a.id)!;
      const said = a.kind === "you"
        ? "The user lets you decide. " + (q.suggest?.options.length ? "You suggested: " + q.suggest.options.map(n => q.options[n - 1].label).join(", ") + ". " : "")
          + "Tell the user your decision before you propose the steps."
        : a.kind === "words" ? "The user wrote: “" + a.said + "”. If this is a question, reply in the chat first. Then ask the question again with the same id."
        : a.said;
      return "- " + a.id + " (" + a.question + "): " + said + (a.note ? "\n  Note: " + a.note : "");
    });
    round.end([why, lines.length ? "Answers:\n" + lines.join("\n") : "", open.length ? "Not answered: " + open.join(", ") + "." : ""]
      .filter(Boolean).join("\n"), now);
    if (why.startsWith("The user ended")) for (const q of round.questions) {
      if (!this.answers.has(q.id)) this.answers.set(q.id, { id: q.id, topic: q.topic, question: q.question, kind: "you", said: "Let Pi decide", short: "Pi decides" });
    }
    this.waits(false);
    this.redraw();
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
    this.explained = { id: q.id, what: option ? "option " + at : "the question" };
    const now = q.id + " " + this.explained.what, twice = now === this.before;
    this.before = now;
    const again = this.round!.questions.filter(other => other === q || !this.answers.has(other.id)).map(other => other.id);
    this.finish("The user wants to know more about " + (option ? "option " + at + " (" + option.label + ") of the question “" : "the question “") + q.question
      + "”. This is not an answer. Explain it in the chat in at most 120 words, in simple technical English. "
      + (option ? "Say what changes for the user. Give an example from this code, with file and line. Say what it costs. Say when to choose it, and when not."
        : "Say why you ask, what depends on the answer, and how the options differ. Give an example from this code, with file and line.")
      + (twice ? " You explained it before, and it was not clear. Explain it in a different way." : " Do not repeat the texts of the panel.")
      + " Read more of the source first if you need it. Then call plan_ask again with the same ids, texts and options for: " + again.join(", ") + ".");
  }

  /** The user sent a message instead. It is delivered only when the tool has returned. */
  interrupted() {
    if (this.round) this.finish("The user sent a message. Reply to it first. Then ask the unanswered questions again with the same ids.");
  }

  /** A new interview counts from zero. */
  reset() {
    if (this.round) return;
    this.answers.clear();
    this.order = [];
    this.choices.clear();
    this.offered.clear();
    this.next = [];
    this.active = false;
  }

  /** Pi has stopped, so nothing more follows. */
  settle() {
    this.explained = undefined;
    this.explanation = "";
    this.active = false;
    this.next = [];
    this.redraw();
  }

  close() { this.active = false; this.finish("The conversation was closed."); }

  /** From the prompt, by a key of the user only. */
  enter() {
    if (!this.waiting) return false;
    this.active = true;
    this.folded = false;
    this.redraw();
    return true;
  }

  leave() { this.active = false; }

  private keepText() {
    if (!this.typing || !this.question) return;
    this.choice[this.typing] = row(this.field.getValue());
  }

  private open(what: "words" | "note") {
    this.typing = what;
    this.field = new Field();
    this.field.setValue(this.choice[what]);
    this.field.focused = true;
  }

  private step(by: number) {
    const { questions } = this.round!;
    const to = this.at + by;
    if (to < 0 || to >= questions.length) return;
    this.at = to;
    this.explanation = "";
  }

  private answer() {
    // The same Enter that was meant for something else must not answer with the choice that came back.
    if (Date.now() - this.back < 1000) return;
    const q = this.question!, c = this.choice;
    const picks = q.several ? [...c.marks].sort() : typeof c.at === "number" ? [c.at] : [];
    const letter = typeof c.at === "string" ? c.at : undefined;
    const { id, topic, question } = q;
    if (letter === "e") return this.finish("The user ended the questions. Decide all other questions. Tell the user your decisions. Then propose the steps.");
    let answer: Answer;
    if (letter === "d") answer = { id, topic, question, kind: "you", said: "Let Pi decide", short: "Pi decides" };
    else if (letter === "o") {
      if (!c.words) return this.open("words");
      answer = { id, topic, question, kind: "words", said: c.words, short: c.words };
    } else if (picks.length) {
      const chosen = picks.map(n => q.options[n - 1]);
      answer = {
        id, topic, question, kind: "options", options: picks, said: chosen.map(o => o.label).join("; "),
        short: chosen.length === 1 ? chosen[0].label : chosen.map(o => o.short ?? o.label).join(", "), ...c.note && { note: c.note },
      };
    } else return;
    this.answers.set(id, answer);
    this.explanation = "";
    const { questions } = this.round!;
    const left = questions.findIndex((other, i) => i > this.at && !this.answers.has(other.id));
    const to = left < 0 ? questions.findIndex(other => !this.answers.has(other.id)) : left;
    if (to < 0) this.finish();
    else this.at = to;
  }

  /** The panel's own keys. Everything is taken while it has them, so that nothing falls into the draft. */
  input(data: string) {
    if (!this.active) return false;
    this.note = "";
    if (this.typing) {
      if (matchesKey(data, "enter")) {
        const what = this.typing;
        this.keepText();
        this.typing = undefined;
        if (what === "words" && !this.choice.words) this.choice.at = undefined;
      } else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
        this.keepText();
        this.typing = undefined;
      } else this.field.handleInput(data);
      this.redraw();
      return true;
    }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.active = false;
      this.folded = true;
    } else if (this.question) this.choose(data);
    this.redraw();
    return true;
  }

  private choose(data: string) {
    const q = this.question!, c = this.choice;
    const count = q.options.length;
    const key = decodePrintableKey(data) ?? data;
    const order = [...q.options.map((_, i) => i + 1), "o", "d", "e"] as const;
    const move = (by: number) => {
      const now = c.at === undefined ? -1 : order.indexOf(c.at);
      c.at = order[now < 0 ? (by > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, now + by))];
    };
    const mark = (n: number) => { if (!c.marks.delete(n)) c.marks.add(n); };
    if (matchesKey(data, "enter")) this.answer();
    else if (key === "j" || matchesKey(data, "down")) move(1);
    else if (key === "k" || matchesKey(data, "up")) move(-1);
    else if (key === "h" || matchesKey(data, "left")) this.step(-1);
    else if (key === "l" || matchesKey(data, "right")) this.step(1);
    else if (/^[1-9]$/.test(key) && Number(key) <= count) {
      c.at = Number(key);
      if (q.several) mark(c.at);
    } else if (key === "x" && q.several && typeof c.at === "number") mark(c.at);
    else if (key === "o") { c.at = "o"; this.open("words"); }
    else if (key === "d" || key === "e") c.at = key;
    else if (key === "i") {
      if (q.several ? c.marks.size : typeof c.at === "number") this.open("note");
      else this.note = "Choose an option before you write a note.";
    } else if (key === "?") this.explain();
    else if (key.length === 1) c.at = undefined; // text for something else must not end in an answer
  }

  /** What Enter does now, in words. */
  private effect() {
    const q = this.question!, c = this.choice;
    if (this.typing) return "keeps your text. Pi does not get it yet.";
    if (c.at === "o") return c.words ? "answers with your text." : "opens the text field.";
    if (c.at === "d") return "lets Pi decide.";
    if (c.at === "e") return "ends the questions.";
    const picks = q.several ? [...c.marks].sort() : typeof c.at === "number" ? [c.at] : [];
    return picks.length ? "answers with " + named(picks) + (c.note ? " and your note" : "") + "." : undefined;
  }

  private get unanswered() { return this.round?.questions.filter(q => !this.answers.has(q.id)) ?? []; }

  /** One mark for each question of the interview, in the order in which Pi first asked it. */
  private stepper(room: number) {
    const { theme } = this.ctx.ui;
    const marks = this.order.map(id => id === this.question?.id ? MARKS.here : this.answers.has(id) ? MARKS.done : MARKS.open);
    return stepper(marks, this.next.length, room).replace(/[━┄]+|./gu, part => part === MARKS.here ? theme.bold(theme.fg("text", part))
      : theme.fg(part === MARKS.done || /\d/.test(part) ? "success" : /[━┄]/.test(part) ? "dim" : "muted", part));
  }

  /** The keys for the last row. */
  keys() {
    if (this.typing) return ["Enter keep", "Ctrl-U delete all", "Esc back"];
    const q = this.question;
    if (!q) return ["Esc prompt", "Space ? keys"];
    const c = this.choice;
    const picked = q.several ? c.marks.size > 0 : typeof c.at === "number";
    const choose = "1–" + q.options.length + (q.several ? " mark" : " choose");
    // The most important first. The panel itself names Enter and Esc, so they go first when there is no room.
    return ["? explain", ...(this.round!.questions.length > 1 ? ["h l question"] : []), ...(picked ? ["i note"] : ["j k move"]),
      ...(this.effect() ? ["Enter answer"] : []), choose, "Esc later", "Space ? keys"];
  }
  get label() { return this.typing ? "INSERT" : "CHOOSE"; }
  get writes() { return !!this.typing; }

  /** One row, while it is put aside or the pane has no room for more. */
  private strip(width: number, lit: boolean, way: string, said = "") {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const q = this.question;
    const wide = width >= 44, inside = width - 2;
    const key = !q || said ? "" : wide ? way : way.replace(/ open$/, "");
    const text = said || (q ? wide ? q.topic : "" : this.explained ? "Pi explains" + (wide ? " " + this.explained.what : "") : wide ? "Pi reads your answer" : "Pi reads");
    const title = q ? fg("warning", theme.bold("? Planning")) : fg("text", "Planning");
    // A topic always gets the room of the longest one, so that the marks keep their form when you go to another question.
    const beside = said ? visibleWidth(said) : q ? (wide ? 12 : 0) : visibleWidth(text);
    const steps = this.stepper(inside - visibleWidth(title) - 4 - beside - (key ? visibleWidth(key) + 2 : 0));
    const left = title + "  " + (said ? "" : steps + "  ") + fg(q ? "text" : "muted", text);
    return fill(lit ? "panel" : "base", " " + sides(left, q && !said ? binding(theme, key) : "", inside), width);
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
      "  o  Write your own answer   d  Let Pi decide   e  End the questions"] : ["Planning"];
    return lines.map(line => truncateToWidth(line, width, "…", true));
  }

  private draw(width: number, rows: number, room: number, lit: boolean, draft: boolean): string[] {
    const way = draft ? "Esc Space pq" : "Enter open";
    if (rows < 14) return [this.strip(width, lit, way, this.active && this.waiting ? "Make the pane larger. Ctrl-S m zooms the pane." : "")];
    if (!this.active && (this.folded || draft && rows < 24)) return this.waiting ? [this.strip(width, lit, way)] : [];
    if (!this.waiting && rows < 24) return [this.strip(width, lit, way)];
    const fit = (most: number, levels: number) => {
      let lines: string[] = [];
      for (let level = 0; level <= levels; level++) {
        lines = this.panel(width, level, lit, draft ? "Esc Space pq open" : way);
        if (lines.length <= most) return lines;
      }
      return levels < 8 ? undefined : lines;
    };
    // An explanation is read above its question, so the panel leaves room for it.
    const beside = this.explanation && rows - 12 - wrapTextWithAnsi(this.explanation, Math.max(8, width - 4)).length - 1;
    const lines = beside && beside < room && fit(beside, 7) || fit(room, 8)!;
    return lines.length > room && !this.active ? [this.strip(width, lit, way)] : lines;
  }

  /** What gives way first: empty rows, consequences of what is not chosen, earlier answers, reasons, rows of the letters. */
  private panel(width: number, level: number, lit: boolean, way: string) {
    const { theme } = this.ctx.ui;
    const fg = theme.fg.bind(theme);
    const q = this.question;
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
    const rule = ([left, line, right]: readonly string[]) => fill(paper, on ? edge(left + line.repeat(width - 2) + right) : "", width);

    out.push(rule(EDGES.top));
    const leave = this.active ? (this.typing ? "Esc back" : q ? "Esc later" : "Esc prompt") : q ? way : "";
    const key = inner < 45 ? leave.replace(/ (later|back|open|prompt)$/, "") : leave;
    put(sides(badge(theme, "Planning", on) + " " + this.stepper(inner - 13 - visibleWidth(key)), key && binding(theme, key), inner));
    if (this.next.length && level < 5 && !this.explained) put(fg("muted", truncateToWidth("Maybe: " + this.next.join(", "), inner, "…")));

    // Each question is in one place: with its answer here, or in the row of topics below.
    const here = (id: string) => id === q?.id;
    const done = this.order.flatMap(id => this.answers.get(id) ?? []);
    const open = this.unanswered;
    const topics = open.length > 1 && level < 8 && !this.explained;
    if (done.length && !this.explained && (level < 4 || !q)) {
      gap();
      const size = Math.max(...done.map(a => visibleWidth(a.topic))) + 2;
      for (const a of done.slice(-6)) {
        put((here(a.id) ? fg("text", MARKS.here + " ") : fg("success", MARKS.done + " ")) + fg(here(a.id) ? "text" : "muted", a.topic + " ".repeat(size - visibleWidth(a.topic)))
          + fg("text", truncateToWidth(a.short, Math.max(4, inner - size - 2), "…")));
      }
    } else if (topics) gap();
    if (topics) {
      const names = (all: boolean) => open.map(o => here(o.id) ? theme.bold(fg("text", MARKS.here + " " + o.topic)) : fg("muted", MARKS.open + (all ? " " + o.topic : ""))).join(all ? "   " : "  ");
      put(visibleWidth(names(true)) <= inner ? names(true) : names(false));
    }
    if (!q) {
      gap();
      wrap(fg("muted", this.explained ? "Pi explains " + this.explained.what + " in the chat. Then Pi asks " + (this.explained.what === "the question" ? "it" : "the question") + " again." : "Pi reads your answer. Then Pi asks more questions or proposes the steps."));
      out.push(rule(EDGES.bottom));
      return out;
    }

    const c = this.choice;
    gap();
    wrap(theme.bold(fg("text", q.question)));
    if (level < 5) wrap(fg("muted", q.why));
    if (level < 2) for (const [place, says] of factRows(q.facts, inner)) put(fg("mdLink", place) + "  " + fg("muted", says));
    else if (level < 5 && q.facts.length) put(factPlaces(q.facts, inner).split(" · ").map(name => fg(/ more$/.test(name) ? "muted" : "mdLink", name)).join(fg("muted", " · ")));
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
    if (q.suggest && (level < 6 || c.at === undefined)) {
      gap();
      const picks = q.suggest.options;
      wrap(theme.bold(fg("toolTitle", picks.length ? "Pi suggests " + named(picks) + ". " : "Pi has no suggestion. ")) + fg("muted", q.suggest.because));
    }
    gap();
    const first = (q.suggest?.options.length ? "Pi uses " + named(q.suggest.options) + "." : "Pi chooses an option.") + " Pi tells you its decisions before the steps.";
    const letters: ["o" | "d" | "e", string, string, string][] = [
      ["o", "Write your own answer or a question", "write", ""], ["d", "Let Pi decide", "let Pi decide", first],
      ["e", "End the questions", "end", "Pi decides all other questions. Pi tells you its decisions before the steps."],
    ];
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
    const to = fg("muted", "To ") + theme.bold(fg("toolTitle", route(this.ctx).lead));
    // The recipient gives way first, then the hint. What Enter does is never cut.
    const last = [does + more, does].find(text => visibleWidth(text) <= inner) ?? truncateToWidth(does, inner, "…");
    put(visibleWidth(last) + visibleWidth(to) + 2 <= inner ? sides(last, to, inner) : last);
    out.push(rule(EDGES.bottom));
    return out;
  }

  private writing(what: "words" | "note", put: (text: string, chosen?: boolean) => void, inner: number, indent: number, before: string) {
    const { theme } = this.ctx.ui;
    const typing = this.typing === what;
    const width = Math.max(8, inner - indent);
    if (!typing) this.field.focused = false;
    const field = typing ? this.field : Object.assign(new Field(), {});
    if (!typing) field.setValue(before + this.choice[what]);
    for (const line of field.rows(width - 1, typing, cell => "\x1b[7m" + cell + "\x1b[27m")) {
      put(" ".repeat(indent) + fill("base", theme.fg("text", line), width), true);
    }
  }
}

const named = (picks: number[]) => (picks.length > 1 ? "options " : "option ") + list(picks);
const list = (picks: number[]) => picks.length < 2 ? String(picks[0]) : picks.slice(0, -1).join(", ") + " and " + picks.at(-1);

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
          suggest: Type.Optional(Type.Object({
            options: Type.Array(Type.Integer(), { description: "Numbers of your options, from 1. Empty if it is a matter of taste" }),
            because: Type.String({ description: "Give a reason from this code or this request. At most 90 characters" }),
          })),
        }), { description: "Ask only questions that do not depend on each other. Ask the other questions after the answer" }),
        next: Type.Optional(Type.Array(Type.String(), { description: "Topics of questions that you expect after this round, at most 3, 12 characters each. Leave it empty if you expect none" })),
      }),
      executionMode: "sequential",
      renderCall: args => new Text("plan_ask " + (Array.isArray(args.questions) ? args.questions.map(q => q?.topic).filter(Boolean).join(" · ") : ""), 0, 0),
      async execute(_id, args, signal, _update, ctx) {
        const asked = current();
        if (!asked) throw new Error("The question panel is not available. Ask in the chat, one question at a time.");
        const questions = checked(args.questions as Question[], ctx);
        const { text, answers } = await asked.ask(questions, (args.next ?? []).map(t => clean(t).slice(0, 12)).filter(Boolean).slice(0, 3), signal);
        return { content: [{ type: "text", text }], details: { answers } };
      },
    });
  });
  pi.on("agent_settled", () => current()?.settle());
}
