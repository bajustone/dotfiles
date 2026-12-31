import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TabSnapshot } from "./tab-host.ts";

const waitFor = async (ready: () => boolean) => {
  const deadline = Date.now() + 12_000;
  while (!ready()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for a private tmux fixture");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};

// A minimal interactive adapter stand-in allows the test to inspect the exact pinned CLI argv.
// Only tmux, the pane processes and the tab host are real; there is no Pi config or model access.
test("TabHost swaps independent processes, protects the pair, and tears down empty parking", async () => {
  const root = realpathSync(mkdtempSync("/tmp/sf-tabs-test-"));
  const socket = join(root, "server.sock");
  const fixture = join(root, "fixture.mjs");
  const checkout = join(root, "checkout #{} $,; '");
  const sessions = join(root, "sessions");
  const project = "fixture-0123456789ab", task = "main", pair = "1".repeat(32), park = "__sf_tabs_" + pair;
  const env = { ...process.env, TMUX: "", TMUX_PANE: "", PI_OFFLINE: "1", npm_config_offline: "true",
    HOME: root, XDG_STATE_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root };
  const tmux = (...args: string[]) => execFileSync("tmux", ["-f", "/dev/null", "-S", socket, ...args], {
    encoding: "utf8", env, timeout: 2000, stdio: ["ignore", "pipe", "ignore"],
  }).trimEnd();
  const savedId = "e47a3917-68e8-4a92-9699-9e404e7174e7";
  const saved = join(sessions, "saved #{q:foo} ; $x ' file.jsonl");
  const theme = join(root, "source-first-mocha.json");
  try {
    mkdirSync(checkout); mkdirSync(sessions);
    writeFileSync(theme, "{}");
    writeFileSync(saved, JSON.stringify({ type: "session", id: savedId, cwd: checkout }) + "\n");
    writeFileSync(fixture, `
import { TabHost } from ${JSON.stringify(new URL("./tab-host.ts", import.meta.url).href)};
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = ${JSON.stringify(root)};
const sessions = ${JSON.stringify(sessions)};
const path = process.argv.includes('--session') ? process.argv[process.argv.indexOf('--session') + 1] : undefined;
const id = path ? JSON.parse(readFileSync(path, 'utf8').split('\\n')[0]).id : randomUUID();
const file = path ?? join(sessions, id + '.jsonl');
const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => id, getSessionFile: () => file, getSessionDir: () => sessions } };
const tab = new TabHost(ctx, () => {});
const pane = process.env.TMUX_PANE;
// The real editor publishes its endpoint only after registration. A premature swap
// would make this process visible before it had a recipient.
if (process.env.SOURCE_FIRST_TAB_ID) {
  await new Promise(resolve => setTimeout(resolve, 140));
  if (execFileSync("tmux", ["display-message", "-pt", pane, "#{@sf-role}"], { encoding: "utf8" }).trim() !== "PI-PARKED") process.exit(1);
}
execFileSync("tmux", ["set-option", "-pt", pane, "@sf-context", process.env.SOURCE_FIRST_PAIR + ":" + process.pid + ":ABC123"]);
const base = join(root, pane);
let text = '';
writeFileSync(base + '.argv', JSON.stringify(process.argv.slice(2)));
console.log('READY');
let busy = false;
setInterval(async () => {
  if (busy || !existsSync(base + '.request')) return;
  busy = true;
  const [op, ...args] = JSON.parse(readFileSync(base + '.request', 'utf8'));
  rmSync(base + '.request');
  let result;
  try {
    if (op === 'snapshot') { tab.refresh(); result = { view: tab.snapshot(), text }; }
    else if (op === 'draft') { text = args[0]; tab.setDraft(text); tab.setStaged(args[1]); }
    else if (op === 'quit') { tab.prepareQuit(); tab.dispose(); process.exit(0); }
    else await tab[op](...args);
  } catch (error) { result = { error: error.message }; }
  writeFileSync(base + '.tmp', JSON.stringify(result ?? {}));
  renameSync(base + '.tmp', base + '.reply');
  busy = false;
}, 20);
`);
    tmux("new-session", "-d", "-s", project, "-n", task, "-c", checkout.replaceAll("#", "##"), "/bin/sleep", "60");
    tmux("set-option", "-g", "@sf-tabs-version", "1");
    tmux("set-option", "-g", "remain-on-exit", "on");
    const source = tmux("display-message", "-p", "#{pane_id}");
    const home = tmux("display-message", "-p", "#{window_id}");
    tmux("set-option", "-p", "-t", source, "@sf-role", "SOURCE");
    for (const [key, value] of [["project", project], ["task", task], ["pair", pair]]) {
      tmux("set-option", "-w", "-t", home, "@sf-" + key, value);
    }
    const first = tmux("split-window", "-hP", "-F", "#{pane_id}", "-t", source,
      "-c", checkout.replaceAll("#", "##"), "/bin/sleep", "60");
    tmux("set-option", "-p", "-t", first, "@sf-role", "PI");
    tmux("respawn-pane", "-k", "-t", first, "/usr/bin/env", "SOURCE_FIRST_PAIR=" + pair,
      "SOURCE_FIRST_LEAD=" + project + "/" + task, process.execPath, fixture,
      "--theme", theme, "--use-theme", "source-first-mocha", "--extension", "/do/not/replay", "not a prompt to repeat");
    const send = async (p: string, ...args: unknown[]) => {
      const base = join(root, p);
      await waitFor(() => existsSync(base + ".argv")).catch(() => assert.fail(tmux("capture-pane", "-p", "-t", p)));
      writeFileSync(base + ".push", JSON.stringify(args));
      renameSync(base + ".push", base + ".request");
      return base;
    };
    const ask = async (p: string, ...args: unknown[]) => {
      const base = await send(p, ...args);
      await waitFor(() => existsSync(base + ".reply"));
      const result = JSON.parse(readFileSync(base + ".reply", "utf8"));
      rmSync(base + ".reply");
      return result as { error?: string; view: TabSnapshot; text: string };
    };
    const initial = (await ask(first, "snapshot")).view;
    assert.equal(initial.available, true);
    assert.equal(initial.tabs[0].name, task);
    const firstId = initial.localId!;
    const sourcePid = tmux("display-message", "-p", "-t", source, "#{pane_pid}");
    const firstPid = tmux("display-message", "-p", "-t", first, "#{pane_pid}");
    const initialFile = tmux("show-options", "-wv", "-t", home, "@sf-session");
    assert.match(initialFile, /\.jsonl$/);
    await ask(first, "draft", "not sent", 2);
    tmux("select-pane", "-t", source);
    assert.match((await ask(first, "newTab")).error ?? "", /Focus/);
    tmux("select-pane", "-t", first);
    assert.equal((await ask(first, "newTab")).error, undefined);
    const swapped = (await ask(first, "snapshot")).view;
    const second = swapped.tabs.find(tab => tab.id === swapped.currentId)!;
    assert.notEqual(second.paneId, first);
    assert.equal(second.name, "chat-2");
    assert.match((await ask(second.paneId, "rename", second.id, "MAIN")).error ?? "", /already has that name/);
    assert.equal(swapped.tabs.find(tab => tab.id === firstId)?.state, "parked");
    assert.equal(swapped.tabs.find(tab => tab.id === firstId)?.draft, true);
    assert.equal(swapped.tabs.find(tab => tab.id === firstId)?.staged, 2);
    assert.equal(tmux("display-message", "-p", "-t", first, "#{session_name}|#{@sf-role}"), park + "|PI-PARKED");
    assert.equal(tmux("display-message", "-p", "-t", source, "#{pane_pid}"), sourcePid);
    assert.equal(tmux("display-message", "-p", "-t", first, "#{pane_pid}"), firstPid);
    assert.equal(tmux("display-message", "-p", "-t", second.paneId, "#{window_id}|#{@sf-role}|#{@sf-window}|#{pane_active}"),
      `${home}|PI|${home}|1`);
    assert.equal(tmux("list-panes", "-s", "-t", `=${park}:`, "-F", "#{@sf-project}:#{@sf-task}"), ":");
    assert.ok(!readFileSync(join(root, second.paneId + ".argv"), "utf8").includes("not a prompt to repeat"));
    assert.ok(!readFileSync(join(root, second.paneId + ".argv"), "utf8").includes("/do/not/replay"));
    assert.notEqual(second.sessionId, initial.tabs[0].sessionId);
    assert.match((await ask(first, "switchTo", second.id)).error ?? "", /Focus/);
    assert.match((await ask(second.paneId, "switchTo", "wrong-pair")).error ?? "", /Focus/);
    assert.equal((await ask(second.paneId, "rename", firstId, `Quote ' " # ; $`)).error, undefined);
    assert.equal((await ask(second.paneId, "openSession", saved, savedId)).error, undefined);
    const resume = (await ask(second.paneId, "snapshot")).view.tabs.find(tab => tab.sessionId === savedId)!;
    assert.equal(resume.sessionFile, saved);
    assert.equal(resume.name, "resumed-3");
    assert.equal(tmux("show-options", "-wv", "-t", home, "@sf-session"), saved);
    assert.equal((await ask(resume.paneId, "switchTo", firstId)).error, undefined);
    const restored = await ask(first, "snapshot");
    assert.equal(restored.text, "not sent");
    assert.equal(restored.view.tabs.find(tab => tab.id === firstId)?.name, `Quote ' " # ; $`);
    assert.equal(tmux("show-options", "-wv", "-t", home, "@sf-session"), initialFile);
    assert.equal((await ask(first, "openSession", saved, savedId)).error, undefined);
    assert.equal((await ask(resume.paneId, "snapshot")).view.currentId, resume.id);
    assert.equal((await ask(resume.paneId, "snapshot")).view.tabs.length, 3);
    const stale = { ...restored.view.tabs.find(tab => tab.id === firstId)!, draft: false };
    assert.match((await ask(resume.paneId, "close", firstId, stale)).error ?? "", /changed/);
    assert.equal((await ask(resume.paneId, "close", second.id)).error, undefined);
    assert.equal((await ask(resume.paneId, "close", firstId)).error, undefined);
    assert.throws(() => tmux("has-session", "-t", "=" + park));
    assert.match((await ask(resume.paneId, "close", resume.id)).error ?? "", /last live Pi/);
    assert.equal((await ask(resume.paneId, "newTab")).error, undefined);
    const newest = (await ask(resume.paneId, "snapshot")).view.tabs.find(tab => tab.id !== resume.id)!;
    tmux("respawn-pane", "-k", "-t", source, "/usr/bin/true");
    await waitFor(() => tmux("display-message", "-p", "-t", source, "#{pane_dead}") === "1");
    assert.equal((await ask(newest.paneId, "snapshot")).view.tabs.length, 2);
    assert.equal((await ask(newest.paneId, "switchTo", resume.id)).error, undefined);
    assert.equal((await ask(resume.paneId, "switchTo", newest.id)).error, undefined);
    await send(newest.paneId, "quit");
    await waitFor(() => tmux("display-message", "-p", "-t", resume.paneId, "#{window_id}|#{@sf-role}") === `${home}|PI`);
    await waitFor(() => {
      try { tmux("has-session", "-t", "=" + park); return false; } catch { return true; }
    });
    assert.equal((await ask(resume.paneId, "snapshot")).view.tabs.length, 1);
  } finally {
    try { tmux("kill-server"); } catch { /* no private server */ }
    rmSync(root, { force: true, recursive: true });
  }
});
