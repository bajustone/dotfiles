import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "sf-worktrees.")), saved = { ...process.env };
const PAIR = "ab".repeat(16), state = join(tmp, "state");
const run = join(import.meta.dir, "../run");
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_STATE_HOME: state, SOURCE_FIRST_PAIR: PAIR });
for (const key of ["TMUX", "TMUX_PANE"]) delete process.env[key];
afterAll(() => {
  for (const key of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "XDG_STATE_HOME", "SOURCE_FIRST_PAIR"]) if (saved[key] === undefined) delete process.env[key];
  Object.assign(process.env, saved);
  rmSync(tmp, { recursive: true, force: true });
});
const repo = join(tmp, "billing"), at = (name: string) => join(tmp, "trees", name);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const commit = (cwd: string, name: string) => { writeFileSync(join(cwd, name), name + "\n"); git(cwd, "add", name); git(cwd, "commit", "-qm", "Add " + name); };
type Report = import("./worktrees.ts").Report;
const list = (cwd = repo): Report => JSON.parse(execFileSync(run, ["worktrees", "list"], { cwd, encoding: "utf8" }));
const by = (report: Report) => Object.fromEntries(report.worktrees.map((w) => [w.path.split("/").at(-1), w]));

beforeAll(() => {
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, "base");
  git(tmp, "clone", "-q", "--bare", repo, "remote.git");
  git(repo, "remote", "add", "origin", join(tmp, "remote.git"));
  git(repo, "fetch", "-q");
  git(repo, "remote", "set-head", "origin", "main");
  git(repo, "switch", "-qc", "wip/refunds");
  const tree = (name: string, branch: string, from: string) => git(repo, "worktree", "add", "-q", "-b", branch, at(name), from);
  tree("keys", "feat/keys", "main");
  commit(at("keys"), "k1"); commit(at("keys"), "k2");
  tree("retry", "feat/retry", "feat/keys");
  commit(at("retry"), "r1");
  tree("metrics", "feat/metrics", "feat/retry");
  commit(at("metrics"), "m1");
  tree("pushed", "fix/pushed", "main");
  commit(at("pushed"), "p1");
  git(at("pushed"), "push", "-q", "origin", "fix/pushed");
  commit(at("pushed"), "p2");
  tree("gone", "spike/gone", "main");
  commit(at("gone"), "g1");
  rmSync(at("gone"), { recursive: true });
  git(repo, "worktree", "add", "-q", "--detach", at("loose"), "main");
  commit(at("loose"), "l1");
  git(repo, "worktree", "lock", "--reason", "on a disk", at("pushed"));
});

test("a stack is counted per stage, and nothing is guessed about a missing folder", () => {
  const report = list(), w = by(report);
  expect([report.base, report.remote]).toEqual(["main", "origin"]);
  expect(report.worktrees.map((x) => x.here)).toEqual([true, ...Array(6).fill(false)]);
  const facts = (name: string) => [w[name].parent, w[name].commits, w[name].total, w[name].unpushed, w[name].files];
  expect(facts("keys")).toEqual([undefined, 2, 2, 2, 0]);
  expect(facts("retry")).toEqual(["refs/heads/feat/keys", 1, 3, 3, 0]);
  expect(facts("metrics")).toEqual(["refs/heads/feat/retry", 1, 4, 4, 0]);
  expect(facts("pushed")).toEqual([undefined, 2, 2, 1, 0]);
  expect(w.pushed.locked).toBe("on a disk");
  expect([w.gone.missing, w.gone.files, w.gone.commits]).toEqual([true, undefined, 1]);
  expect([w.loose.branch, w.loose.loose, w.loose.commits]).toEqual([undefined, true, 1]);
  expect(w.metrics.start).toBe(git(repo, "rev-parse", "feat/retry"));
  expect(w.metrics.root).toBe(git(repo, "rev-parse", "main"));
  expect(w.metrics.subject).toBe("Add m1");
  expect(w.keys.changed).toBeUndefined(); // no message yet
});
test("since your message: commits, files and new worktrees, whoever made them", () => {
  // Files from before the message do not count, although they are still uncommitted.
  writeFileSync(join(at("retry"), "old"), "old\n");
  utimesSync(join(at("retry"), "old"), 1e9, 1e9);
  execFileSync(run, ["turns", "mark"], { cwd: repo });
  const changed = () => list().worktrees.filter((w) => w.changed).map((w) => w.path.split("/").at(-1)).sort();
  expect(changed()).toEqual([]);
  expect(by(list()).retry.files).toBe(1);
  commit(at("keys"), "k3");
  writeFileSync(join(at("metrics"), "new"), "new\n");
  git(repo, "worktree", "add", "-q", "-b", "feat/later", at("later"), "main");
  expect(changed()).toEqual(["keys", "later", "metrics"]);
  const file = join(state, "source-first/turns", PAIR, "worktrees");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // The next message starts again, and the lower branch has moved: the upper ones no longer contain it.
  execFileSync(run, ["turns", "mark"], { cwd: repo });
  expect(changed()).toEqual([]);
  expect([by(list()).retry.parent, by(list()).retry.commits]).toEqual([undefined, 3]);
});
test("another worktree is compared with its stage or all of it, with its uncommitted files", () => {
  const { start, root } = by(list()).metrics;
  const names = (commit: string) => {
    const raw = execFileSync(run, ["turns", "changes", "commit", commit], { cwd: at("metrics") });
    const stop = raw.indexOf(10), head = JSON.parse(raw.subarray(0, stop).toString());
    expect(head.scope).toBe("commit");
    return head.files.map((f: { path: [number, number] }) => raw.subarray(stop + 1 + f.path[0], stop + 1 + f.path[0] + f.path[1]).toString()).sort();
  };
  expect(names(start!)).toEqual(["m1", "new"]);
  expect(names(root!)).toEqual(["k1", "k2", "m1", "new", "r1"]);
  expect(git(at("metrics"), "status", "--porcelain")).toBe("?? new"); // nothing was added to its index
  expect(() => execFileSync(run, ["turns", "changes", "commit", "--output=x"], { cwd: at("metrics"), stdio: "ignore" })).toThrow();
});
test("the base can be chosen for a project, but only a branch that exists", () => {
  const base = (...args: string[]) => execFileSync(run, ["worktrees", "base", ...args], { cwd: at("keys"), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  for (const bad of ["nothing", "--all", "../x"]) expect(() => base(bad)).toThrow();
  base("feat/retry");
  expect([list().base, by(list()).metrics.total]).toEqual(["feat/retry", 1]);
  base();
  expect(list().base).toBe("main");
});
test("a folder outside Git is an error, not an empty list", () => {
  expect(() => execFileSync(run, ["worktrees", "list"], { cwd: tmp, stdio: "ignore" })).toThrow();
});

// ── Where Pi worked ──
mock.module("@earendil-works/pi-tui", () => ({ stripTerminalSequences: (s: string) => s, truncateToWidth: (s: string) => s, visibleWidth: (s: string) => s.length, wrapTextWithAnsi: (s: string) => [s], matchesKey: () => false }));
const adapter = "../pi/worked.ts"; // its types need Pi, which this package does not install
const { Worked, startsIn } = await import(adapter);
let worked: any;
const said = () => worked.said().map((s: any) => s.pieces.map((p: any) => p.text).join(""));
const edit = (path: string, ok = true) => worked.saw("edit", { path }, ok);
const bash = (command: string, ok = true) => worked.saw("bash", { command }, ok);
beforeEach(() => { worked = new Worked(repo); });

test("only a command that says first where it starts counts, and nothing a shell must work out", () => {
  const cases: [string, string | undefined][] = [
    ["cd /a/b && npm test", "/a/b"], ["set -eu; cd '/a b' && ls", "/a b"], ["set -euo pipefail\ncd \"/a/b\"\nls", "/a/b"], ["(cd /a && ls)", "/a"],
    ["cd ~/x && ls", join(homedir(), "x")], ["cd \"$HOME/x\"; ls", join(homedir(), "x")], ["cd sub && ls", join(repo, "sub")], ["cd /a\\ b && ls", "/a b"],
    ["git -C /a/b log", "/a/b"], ["git -c x=y -C /a/b log", "/a/b"],
    ["cd $W && ls", undefined], ["cd `pwd` && ls", undefined], ["cd \"~/x\" && ls", join(repo, "~/x")], ["ls /a && cd /b && ls", undefined],
    ["echo cd /a && ls", undefined], ["cd /a || exit", undefined], ["npm test --prefix /a", undefined],
  ];
  for (const [command, path] of cases) expect([command, startsIn(command, repo)]).toEqual([command, path]);
});
test("the latest place comes first, with the verb that is certain", () => {
  expect(said()).toEqual([]);
  edit(join(repo, "base"));
  expect(said()).toEqual([]);
  bash(`cd ${at("keys")} && npm test`, false); // it ran there, whatever it returned
  expect(said()[0]).toBe("ran in feat/keys, edited here");
  edit(join(at("keys"), "deep/new/file.ts"));
  expect(said()[0]).toBe("edited in feat/keys");
  bash(`cd ${at("keys")} && git commit`);
  expect(said()[0]).toBe("edited in feat/keys");
  // One edit, then an hour of commands somewhere else: the row must follow the commands.
  bash(`git -C ${at("retry")} status`);
  expect(said()).toEqual(["ran in feat/retry, edited in feat/keys", "ran in feat/retry, edited in …/keys", "ran in feat/retry and 1 more", "ran in …/retry and 1 more"]);
  bash(`cd ${at("metrics")} && ls`);
  expect(said()[0]).toBe("ran in feat/metrics, edited in feat/keys and 1 more");
  expect(said().at(-1)).toBe("ran in …/metrics and 2 more");
  edit(join(repo, "base"));
  expect(said()[0]).toBe("edited here, also in feat/keys and 2 more");
});
test("what is no other place to work leaves no trace", () => {
  expect([edit("/etc/hosts"), edit(join(tmp, "note.md")), edit(join(at("keys"), "k1"), false), bash("npm test"), bash("cd /etc && ls"), bash(`cd ${repo} && ls`),
    bash(`cat ${at("keys")}/k1`), worked.saw("read", { path: join(at("keys"), "k1") }, true)]).toEqual(Array(8).fill(false));
  expect(said()).toEqual([]);
});
test("a message keeps the row; a run that edits only here ends it", () => {
  edit(join(at("keys"), "k1"));
  worked.settle();
  worked.settle(); // a question about the status
  expect(said()[0]).toBe("edited in feat/keys");
  edit(join(repo, "base"));
  expect(said()[0]).toBe("edited here, also in feat/keys");
  worked.settle();
  expect(said()).toEqual([]);
});
test("detached, removed and foreign folders are named for what they are", () => {
  edit(join(at("loose"), "l1"));
  expect(said()[0]).toBe("edited in …/loose @ " + git(at("loose"), "rev-parse", "HEAD").slice(0, 8));
  const other = join(tmp, "docs-site");
  mkdirSync(other);
  git(other, "init", "-q");
  edit(join(other, "index.md"));
  expect(said()[0]).toBe("edited in …/docs-site, other repo and 1 more");
  git(repo, "worktree", "add", "-q", "-b", "feat/brief", at("brief"), "main");
  edit(join(at("brief"), "x"));
  git(repo, "worktree", "remove", "--force", at("brief"));
  worked.named = undefined;
  expect(said()[0]).toStartWith("edited in …/brief, folder gone");
  expect(worked.said()[0].icon).toBe("gone");
});
test("calls inside a script count, also after a resume; the list gets the times", () => {
  const user = { type: "message", message: { role: "user", content: "go" } };
  const calls = (name: string, args: object, nested: object[] = []) => [
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: name, name, arguments: args }] } },
    { type: "message", message: { role: "toolResult", toolCallId: name, isError: false, timestamp: 1000, nestedCalls: { calls: nested } } }];
  worked.replay([user, ...calls("codemode", { code: "" }, [
    { name: "edit", arguments: { path: join(at("keys"), "k1") }, status: "ok" }, { name: "write", argumentsBytes: 9000, status: "ok" },
    { name: "edit", arguments: { path: join(at("retry"), "r1") }, status: "error" }]), user]);
  expect(said()).toEqual(["edited in feat/keys", "edited in …/keys"]);
  worked.publish();
  const other = new Worked(repo); // another tab of the same window
  other.saw("bash", { command: `cd ${at("keys")} && ls` }, true, 5000);
  other.publish();
  const file = join(state, "source-first/turns", PAIR, "worked");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ [at("keys")]: { edited: 1000, ran: 5000 } });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(existsSync(join(tmp, "trees/keys/.git"))).toBe(true);
});
