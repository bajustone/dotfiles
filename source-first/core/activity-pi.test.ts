import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

// Simulate only the public Pi events/RPC and paired pane. Run the copied adapter
// in Node with a fake tmux and writer; no user's Pi, tmux, clipboard or model.
const fixture = `
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { existsSync, readFileSync } = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");
const { Agents, observe } = require("./agents.js");
const { Tray, listen } = require("./context.js");
const { recipient } = require("./modal.js");
const rpc = "subagents:rpc:v1:";
const bus = new EventEmitter(), lifecycle = new EventEmitter();
const pi = { on: lifecycle.on.bind(lifecycle), events: {
  on: (name, cb) => { bus.on(name, cb); return () => bus.off(name, cb); },
  emit: bus.emit.bind(bus),
} };
const start = Date.now(), initialSession = "a0a0a0a0-1000-4000-8000-00a0a0a0a0a0";
let session = initialSession, linked = true, idle = true, leaf, notifications = 0;
const ctx = { cwd: process.cwd(), sessionManager: {
  getSessionId: () => session, getSessionName: () => undefined, getSessionFile: () => undefined, getLeafEntry: () => leaf,
}, isIdle: () => idle, hasPendingMessages: () => false, ui: { notify: () => notifications++ } };
const active = { key: "secret-active-key", agent: "secret-agent", goal: "secret-goal", model: "secret-model" };
const old = { id: "secret-old-id", state: "complete", label: "secret-label" };
const unseenOld = { id: "secret-hidden-id", state: "failed" };
const observed = { id: "secret-new-id", state: "running" };
let entries = [active], runs = [observed, old], limited = true;
bus.on(rpc + "request", r => {
  assert.deepEqual(r.params, {});
  const data = r.method === "ping" ? {
    version: 1, session: { sessionId: linked ? session : "unrelated" }, capabilities: { fleetStatus: { version: 1 } },
  } : r.method === "status" ? {
    fleet: { version: 1, totalActive: entries.length, entries },
    asyncSnapshot: { version: 1, runs, omitted: { runs: limited ? 1 : 0 } },
  } : assert.fail("unexpected RPC method " + r.method);
  bus.emit(rpc + "reply:" + r.requestId, { version: 1, requestId: r.requestId, success: true, data });
});
const batches = () => readFileSync("observations.jsonl", "utf8").split("\\n").slice(0, -1).map(line => JSON.parse(line));
const rows = () => batches().flat();
async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await sleep(15);
  }
  assert.fail("timed out: " + JSON.stringify(rows()));
}
let agents = new Agents(pi, ctx, () => {});
observe(pi, () => agents);
const event = (name, data = {}) => lifecycle.emit(name, data, ctx);
const connect = () => listen(ctx, new Tray(), () => true, () => {}, agents, () => [], {});
(async () => {
  process.env.TMUX_PANE = "%5";
  process.env.SF_PID = String(process.pid);
  process.env.SOURCE_FIRST_PAIR = "a".repeat(32);
  process.env.SF_ROLE = "SOURCE";
  assert.ok(connect());
  await until(() => notifications === 1);
  await agents.snapshot();
  event("agent_start");
  event("agent_settled", { aborted: false });
  await sleep(50);
  assert.deepEqual(rows(), []);
  agents.close();

  process.env.SF_ROLE = "PI";
  agents = new Agents(pi, ctx, () => {});
  const stop = connect();
  try {
    await agents.snapshot();
    await until(() => rows().length === 2);
    await agents.snapshot();
    // Activity can finish while the recent projection is still clipped.
    observed.state = "paused";
    runs = [observed, unseenOld, old];
    await agents.snapshot();
    limited = false;
    await agents.snapshot();
    entries = [];
    await agents.snapshot();
    linked = false;
    await agents.snapshot();
    linked = true;
    observed.state = "complete";
    await agents.snapshot();
    await agents.snapshot();
    await until(() => rows().length === 8);
    const fleet = rows().filter(r => r.kind === "fleet").map(r => [r.state, r.count, r.omitted]);
    assert.deepEqual(fleet, [["partial", 1, 0], ["reported", 1, 0], ["reported", 0, 0],
      ["unknown", undefined, undefined], ["reported", 0, 0]]);
    const children = rows().filter(r => r.kind === "child");
    assert.deepEqual(children.map(r => r.state), ["active", "paused", "complete"]);
    assert.equal(children[1].ref, children[2].ref);
    assert.notEqual(children[0].ref, children[1].ref);

    event("agent_start"); event("agent_start");
    event("ui_prompt_start"); event("ui_prompt_start"); event("ui_prompt_end");
    event("agent_settled", { aborted: false });
    event("agent_start"); event("agent_end", { messages: [{ role: "assistant", stopReason: "error" }] });
    event("agent_settled", { aborted: false });
    event("agent_start"); event("agent_settled", { aborted: true });
    assert.ok(agents.setHold(true, "stale"));
    assert.equal(agents.setHold(true, (await agents.snapshot(true)).lead.ticket), undefined);
    idle = false;
    assert.ok(agents.setHold(false, (await agents.snapshot(true)).lead.ticket));
    idle = true;
    assert.equal(agents.setHold(false, (await agents.snapshot(true)).lead.ticket), undefined);
    // A rename invalidates the old ticket even before a fresh snapshot is read.
    process.env.SOURCE_FIRST_LEAD = "demo-0123456789ab/main";
    let { name, ticket } = (await agents.snapshot(true)).lead;
    assert.equal(name, "pi:main");
    assert.equal((await agents.snapshot(true)).lead.ticket, ticket);
    recipient.tab = () => "tests\\x1b\\u202e";
    assert.match(agents.setHold(true, ticket), /^Lead changed/);
    const renamed = (await agents.snapshot(true)).lead;
    assert.equal(renamed.name, "pi:tests");
    assert.match(agents.setHold(true, ticket), /^Lead changed/);
    recipient.tab = undefined;
    assert.match(agents.setHold(true, renamed.ticket), /^Lead changed/);
    ({ name, ticket } = (await agents.snapshot(true)).lead);
    assert.equal(name, "pi:main");
    assert.ok(!agents.held && ticket !== renamed.ticket);
    const message = { role: "toolResult", toolName: "edit", toolCallId: "secret-tool-id", isError: false,
      content: ["secret-output"], arguments: { path: "/secret-argument" } };
    leaf = { type: "message", message, id: "abcdef01" };
    event("message_end", { message });
    event("message_end", { message: { ...message, toolName: "bash", toolCallId: "secret-bash", isError: true } });
    event("message_end", { message: { ...message, toolName: "read" } });
    await until(() => rows().length === 20);
    assert.deepEqual(rows().filter(r => r.kind === "lead").map(r => r.state),
      ["working", "waiting", "working", "done", "working", "error", "working", "stopped"]);
    assert.deepEqual(rows().filter(r => r.kind === "tools").map(r => r.state), ["held", "released"]);
    assert.deepEqual(rows().filter(r => r.kind === "tool").map(r => [r.state, r.tool, r.entry]),
      [["returned", "edit", "abcdef01"], ["error", "bash", undefined]]);
    const end = Date.now();
    const keys = { fleet: ["at", "kind", "state", "session", "count", "omitted"], child: ["at", "kind", "state", "session", "ref"],
      tool: ["at", "kind", "state", "session", "ref", "tool", "entry"], lead: ["at", "kind", "state", "session"],
      tools: ["at", "kind", "state", "session"] };
    for (const row of rows()) {
      assert.ok(Object.keys(row).every(key => keys[row.kind].includes(key)));
      assert.ok(Number.isInteger(row.at) && row.at >= start && row.at <= end);
      assert.equal(row.session, initialSession);
      if (row.kind === "tool" || row.kind === "child") assert.match(row.ref, /^[0-9a-f]{16}$/);
    }
    assert.doesNotMatch(JSON.stringify(rows()), /secret|project|task/);

    // Coalesce a burst while a deliberately slow helper is already running.
    event("message_end", { message });
    await until(() => existsSync("writing"));
    for (let i = 0; i < 70; i++) event("message_end", { message: { ...message, toolCallId: "burst-" + i } });
    await until(() => rows().length === 85);
    assert.deepEqual(batches().slice(-2).map(batch => batch.length), [1, 64]);
    assert.ok(!existsSync("overlap"));

    // A session change before the debounce must discard queued observations.
    event("message_end", { message });
    session = "bb00bb00-1000-4000-8000-00bb00bb00bb";
    await sleep(200);
    assert.equal(rows().length, 85);
  } finally {
    agents.close();
    await stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
`;

test("native Pi only records verified, deduped and bounded activity", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "sf-pi-activity."));
  try {
    for (const name of ["agents", "activity", "context", "modal", "log"]) {
      const source = readFileSync(new URL(`../pi/${name}.ts`, import.meta.url), "utf8");
      const { outputText } = ts.transpileModule(source, { fileName: name + ".ts", compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, rewriteRelativeImportExtensions: true,
      } });
      writeFileSync(join(dir, name + ".js"), outputText);
    }
    const tui = join(dir, "node_modules/@earendil-works/pi-tui");
    mkdirSync(tui, { recursive: true });
    writeFileSync(join(tui, "index.js"), "exports.stripTerminalSequences = s => s;");
    writeFileSync(join(dir, "fixture.cjs"), fixture);
    writeFileSync(join(dir, "observations.jsonl"), "");
    writeFileSync(join(dir, "tmux"), `#!/bin/sh
if [ "$1" = display-message ]; then printf '%s:%s:@1\\n' "$SF_PID" "$SF_ROLE"; fi
`, { mode: 0o700 });
    writeFileSync(join(dir, "run"), `#!/bin/sh
set -eu
[ "$1" = history ] && [ "$2" = record ] && [ "$#" = 2 ] && [ "$PWD" = "$HOME" ]
if [ -e writing ]; then touch overlap; exit 1; fi
touch writing
cat > batch
sleep .1
rm writing
{ cat batch; printf '\\n'; } >> observations.jsonl
`, { mode: 0o700 });
    const node = Bun.which("node");
    if (!node) throw Error("Node is required for the native Pi adapter");
    const result = Bun.spawnSync([node, "fixture.cjs"], { cwd: dir, timeout: 8000, env: {
      PATH: dir + ":/usr/bin:/bin", HOME: dir, TMPDIR: dir, TMUX: join(dir, "unused.sock"),
      XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data"),
      XDG_CACHE_HOME: join(dir, "cache"), XDG_STATE_HOME: join(dir, "state"),
    } });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 10_000);
