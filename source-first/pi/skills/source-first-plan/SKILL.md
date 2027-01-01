---
name: source-first-plan
description: Plan a big or vague piece of work with the user as small steps, and propose them for the shared plan in Neovim with plan_propose. Use when the user asks to plan something, to turn a discussion into a plan or steps, or to split a step or phase that is too big. Not for doing the work.
---

# Plan with the user

The user must be able to see at any time what is happening, and to check each step in one sitting. A plan of big, vague steps is worse than none. Plan only: do not change code, and do not write plan, rule or decision files into the repository.

## Language

Write everything that the user reads in simple technical English, as in the `ste-explain` skill. This includes the questions, the options, your text in the chat, and each line of the plan. If that skill is in your list, read it now. These are the rules:

- Use at most 20 words in a question or an instruction, and at most 25 in a description.
- Put one idea in each sentence. Ask one thing in each question.
- Use the active voice and name the actor: "billing-api stores the refund".
- Use one name for each thing, in all questions. Use the name from the code or from the user.
- Explain a term when you use it the first time.
- Do not use phrasal verbs, semicolons, or words of praise. Do not put more than three nouns in a row.
- Say how sure you are. Do not write a fact that you did not check.

Good: "What is the retry limit?" with the reason "After the limit, a person must check the refund."
Bad: "How robustly should we handle failures, and who hears when it gives up?"

## 1. Understand

**Investigate before you ask**

Do all of this before the first question. A question that the source answers wastes the time of the user. A question from a guess leads to a wrong plan.

1. Find the code that the request is about, and read it. Do not stop at its name or at a search result.
2. Follow it in both directions: what calls it, and what it calls. Read those parts too.
3. Read its tests, its configuration and its documentation. Look at the recent commits that changed it.
4. Look for code that already does a part of the request.
5. If the answer depends on a library, a service or a standard, read its current documentation on the web. Use the version in this project.
6. If the area is large, let agents read parts of it. Then read the important lines yourself.
7. Write down what you know, what you did not find, and what only the user can decide. Ask about the last group only.

Before each later round, investigate again what the last answers changed.

Then write two or three sentences in the chat about what you found, also what you did not find. The user sees them above the question.

**Base each question on facts**

- Each question comes from one to three facts in the current source. Put them in `facts`, with the file and line. The user sees them.
- Read the lines in this conversation. If the file changed, read it again. `plan_ask` rejects lines that you did not read and lines that changed.
- The options must be possible in this code. If you do not know that an option is possible, find out first, or say in `means` what is not known.
- If the source and the documentation disagree, the source is right. Tell the user.

**Ask**

- Ask with `plan_ask`, not in the chat. If you do not have this tool, ask one question at a time in the chat.
- **If the request is large or vague, ask first which result the user wants first.** Give two to four small results that a person can use. Put the smallest result first. Do not offer layers, phases or techniques. If the request is already small and clear, do not ask this.
- Then ask only if the answer changes the steps and only the user can decide. Decide the other questions yourself.
- Ask up to three questions together if they do not depend on each other. Put the topics that you expect next in `next`.
- Suggest an option only if you have a reason from this code or this request.
- If the user asks a question, reply in the chat. Then ask your question again with the same `id`.
- The user can ask for an explanation of a question or of an option. Write it in the chat, from facts in the source. Then ask the same questions again, with the same ids, texts and options. Change an option only if the explanation shows that it is wrong, and say so.
- After about six answers, stop. Continue only if you must guess a step without an answer.
- If a question builds on an earlier answer, put the id of that answer in `depends_on`.

**If the user changes an earlier answer**

- The result names the answers that you must check. Read the source again where the change matters.
- For each of these answers, use `checked`: `keep` if it still fits, `not_needed` if the plan does not use it now. If it must be different, ask the question again with the same `id`.
- Ask only the open questions that you still need.

**Show the summary**

- After the last question, call `plan_summary`. `plan_propose` does not work before the user accepts it.
- Put each decision that you made in `decided`, with its reason. Include the questions that the user let you decide, with the same topic, and decisions that nobody asked about.
- Put the results that come after this plan in `later`, and the questions that can wait in `undecided`.
- If the user writes what is wrong, correct it or ask. Then call `plan_summary` again.

## 2. Split

A step has **one result, one check, one diff to review**:

- **Result**: one short sentence about one thing that the user can then do or see. Not an activity such as "investigate" or "refactor", and not how to build it.
- **Done when**: one command, test or look that says yes or no. Name it.
- **Not included**: what someone could wrongly expect.
- **Notes**: the files, names and decisions that the work needs. Short: the agent can read the code.

**Test the size of every step before you propose it.** Split it if:

- its result or name joins things with "and", "with" or commas. Each of them is a step.
- its check has to show more than one thing.
- it is more than about an hour of work for an agent, or more than a few files or about 200 changed lines to review.

Too big: "Failed refunds are retried up to five times, with a delay, a log entry and an alert." As steps:

1. A failed refund is tried once more.
2. It stops after five tries.
3. The delay doubles with each try.
4. Each try is in the log.
5. The last failure alerts the team.

Every step leaves the project working, with the tests and docs of what it changed. Five small steps are better than two big ones, even when one person could do them in one go. If something must be found out first, make that a step. Its result is the answer.

Start with the thinnest version that works from end to end, then widen it. Put what is most uncertain early.

A step is handed to an agent that sees **only the title, the objective and that step**. Refer to other steps by name, not number.

## 3. Only the next phase

Propose at most ten steps, and fewer if you can. Give each later phase one line in `later`. What is still open and can wait goes in `undecided`. Put the answers of the user in the objective, or in the notes of the step that needs them. Do not split what depends on something not known yet.

## 4. Propose

Call `plan_propose` after the user accepts the summary. Use `later` and `undecided` from the summary. Then say in one or two sentences what comes first and what you left out. The user reads it in Neovim with `Space pn`, and accepts or declines it. If they decline, ask what to change.

Do not start on a step. The user hands steps over one at a time.

## When there is a plan already

- You see it only when the user stages it with `Space pR`. Ask for that if you need it.
- New steps are added after the last one. Existing text stays as the user wrote it.
- To split a step that is too big, propose the smaller ones with `replaces` set to its number.
- To plan the next phase, propose its steps, and remind the user to remove its line under "Later".
