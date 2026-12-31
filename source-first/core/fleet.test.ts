import { afterEach, expect, test, spyOn } from "bun:test";
import subprocess from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fleet from "./fleet.ts";
import * as picker from "./picker.ts";
import * as projects from "./projects.ts";

const root = "/tmp/billing-api",
  project = projects.identity(root),
  store = "/tmp/worktrees";
let run: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  run?.mockRestore();
});
function record(values: Partial<Record<string, string>> = {}): Map<string, string> {
  return new Map(
    Object.entries({
      session_id: "$0",
      window_id: "@0",
      session_name: project,
      "@sf-project": project,
      "@sf-task": "main",
      "@sf-root": root,
      "@sf-role": "PI",
      pane_id: "%0",
      pane_pid: "123",
      pane_dead: "0",
      pane_start_path: root,
      "@sf-context": "ab".repeat(16) + ":123:aB3xYz",
      "@sf-owner": "ab".repeat(16) + ":123:aB3xYz",
      "@sf-window": "",
      "@sf-pid": "",
      "@sf-state": "working",
      "@sf-children": "3",
      "@sf-plain": "",
      ...values,
    }) as [string, string][],
  );
}
function server(records: Map<string, string>[], profile = "1") {
  const spy = spyOn(subprocess, "spawnSync").mockImplementation((_cmd, args?) => {
    const fmt = (args as string[]).at(-1)!,
      nonce = fmt.split("\t")[0];
    return {
      status: 0,
      stdout:
        profile +
        "\n" +
        records
          .map((record) => [nonce, ...fleet.FIELDS.map((field) => record.get(field) ?? ""), nonce].join("\t"))
          .join("\n") +
        "\n",
      stderr: "",
    } as never;
  });
  run = spy;
  return spy;
}
test("nonce-fenced rows cannot forge a task with embedded tabs or newlines", () => {
  const spy = server([
    record(),
    record({ window_id: "@1", "@sf-task": "retry", "@sf-state": "idle\n$0\t@0\tforged\tidle" }),
  ]);
  expect(fleet.panes(["tmux", "-S", "/disposable"], {})).toHaveLength(1);
  const args = spy.mock.calls[0][1] as string[];
  expect(args).toContain("-N");
  expect(args).toContain("-u");
  expect(fleet.agents(["tmux"], store, {})).toHaveLength(1);
});
test("no-server is read-only, incompatible and operational failures are explicit", () => {
  const spy = server([], "0");
  expect(() => fleet.panes(["tmux"], {})).toThrow("unrelated or incompatible");
  spy.mockReturnValue({ status: 1, stdout: "", stderr: "no server running on /disposable" } as never);
  expect(fleet.panes(["tmux"], {})).toEqual([]);
  spy.mockReturnValue({ status: 1, stdout: "", stderr: "permission denied\n" } as never);
  expect(() => fleet.panes(["tmux"], {})).toThrow(
    "source-first: cannot read the task server: 'permission denied'",
  );
});
test("only live owned, bounded telemetry is accepted, including legacy empty window/pid", () => {
  const agent = new fleet.Agent("$0", "@0", project, "main", root);
  for (const state of fleet.STATES)
    expect(fleet.lead(agent, [record({ "@sf-state": state })], store).state).toBe(state);
  for (const values of [
    { "@sf-owner": "" },
    { "@sf-owner": "stale" },
    { "@sf-context": "junk", "@sf-owner": "junk" },
    { "@sf-context": "", "@sf-owner": "" },
    { "@sf-pid": "1" },
    { "@sf-window": "@99" },
    { "@sf-state": "winning" },
    { "@sf-state": "#{session_name}" },
    { "@sf-context": "ab".repeat(16) + ":1:aB3xYz", "@sf-owner": "ab".repeat(16) + ":1:aB3xYz" },
  ]) {
    const result = fleet.lead(agent, [record(values)], store);
    expect([result.state, result.children]).toEqual(["unavailable", "-"]);
  }
  for (const count of ["?", "1private", "10000", "00"])
    expect(fleet.lead(agent, [record({ "@sf-children": count })], store).children).toBe("-");
  expect(
    fleet.lead(agent, [record({ "@sf-children": "9999", "@sf-window": "@0", "@sf-pid": "123" })], store).children,
  ).toBe("9999");
  expect(fleet.validContext("ab".repeat(16) + ":123:aB3xYz\n", "123")).toBe(false);
});
test("missing, duplicate, swapped, exited leads and duplicate task windows stay distinguishable", () => {
  const agent = new fleet.Agent("$0", "@0", project, "main", root);
  expect(fleet.lead(agent, [], store).state).toBe("missing");
  expect(fleet.lead(agent, [record(), record()], store).state).toBe("ambiguous");
  expect(fleet.lead(agent, [record({ pane_start_path: "/other" })], store).state).toBe("ambiguous");
  expect(fleet.lead(agent, [record({ pane_dead: "1" })], store).state).toBe("exited");
  const task = new fleet.Agent("$0", "@1", project, "retry", root);
  expect(fleet.lead(task, [record({ pane_start_path: join(store, project, "retry") })], store).state).toBe(
    "working",
  );
  server([record(), record({ window_id: "@1" })]);
  expect(fleet.agents(["tmux"], store, {}).map((agent) => [agent.state, agent.children])).toEqual([
    ["ambiguous", "-"],
    ["ambiguous", "-"],
  ]);
});
test("unrecognised windows warn once per window, plain windows do not", () => {
  server([
    record({ "@sf-project": "wrong" }),
    record({ "@sf-project": "wrong", pane_id: "%1" }),
    record({ window_id: "@1", "@sf-project": "", "@sf-plain": "1" }),
  ]);
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(fleet.agents(["tmux"], store, {}, true)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "source-first: 1 older or unrecognised window(s) not shown; inspect with Ctrl-S w",
    );
  } finally {
    warn.mockRestore();
  }
});
const pair = "ab".repeat(16),
  warning = "source-first: 1 older or unrecognised window(s) not shown; inspect with Ctrl-S w";
function visible(background: string, values: Partial<Record<string, string>> = {}) {
  return record({
    "@sf-pair": pair, "@sf-window": "@0", "@sf-pid": "123", "@sf-state": "idle", "@sf-children": "0",
    "@sf-background": background, ...values,
  });
}
function parkedTab(values: Partial<Record<string, string>> = {}) {
  return record({
    session_id: "$9", window_id: "@9", session_name: "__sf_tabs_" + pair, window_name: "tab-" + "cd".repeat(16),
    window_panes: "1", pane_id: "%9", pane_pid: "456", "@sf-project": "", "@sf-task": "", "@sf-root": "",
    "@sf-role": "PI-PARKED", "@sf-tabs-home": "$0:@0", "@sf-tab-owner": pair + ":456:" + "cd".repeat(16), ...values,
  });
}
function read(records: Map<string, string>[]) {
  server(records);
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    const found = fleet.agents(["tmux"], store, {}, true);
    return { found, warnings: warn.mock.calls.map(([line]) => line) };
  } finally {
    warn.mockRestore();
    run?.mockRestore();
  }
}
test("a parked tab's activity is reported beside the visible lead, in any pane order", () => {
  for (const state of ["working", "waiting", "error"])
    for (const records of [[visible(state), parkedTab()], [parkedTab(), visible(state)]]) {
      const { found, warnings } = read(records);
      expect(found.map((agent) => [agent.state, agent.children, agent.background])).toEqual([["idle", "0", state]]);
      expect(found[0].pane).toBe("%0");
      expect(found[0].identity.background).toBe("");
      expect(warnings).toEqual([]);
    }
  const named = join(store, project, "retry");
  const { found, warnings } = read([
    visible("working", { "@sf-task": "retry", pane_start_path: named }), parkedTab({ pane_start_path: named }),
  ]);
  expect([found[0].background, warnings]).toEqual(["working", []]);
});
test("invalid or stale parked activity never changes the lead", () => {
  for (const background of ["", "idle", "done", "winning", "working ", "#{session_name}"])
    expect(read([visible(background), parkedTab()]).found[0].background).toBe("");
  for (const values of [
    { "@sf-window": "" }, { "@sf-pid": "" }, { "@sf-window": "@99" }, { "@sf-pid": "1" }, { "@sf-owner": "stale" },
    { "@sf-state": "winning" }, { pane_dead: "1" }, { pane_start_path: "/other" }, { "@sf-role": "" },
  ])
    expect(read([visible("waiting", values), parkedTab()]).found[0].background).toBe("");
  const otherContext = "ef".repeat(16) + ":123:aB3xYz";
  const foreign = visible("working", { "@sf-context": otherContext, "@sf-owner": otherContext });
  expect(read([foreign, parkedTab()]).found[0].background).toBe("");
  // The tabs are gone, exited, still starting or belong to another task.
  const starting = { "@sf-role": "", "@sf-tab-owner": "" };
  for (const records of [
    [], [parkedTab({ pane_dead: "1" })], [parkedTab(starting)], [parkedTab({ "@sf-tabs-home": "$0:@1" })],
  ]) {
    const [agent] = read([visible("waiting"), ...records]).found;
    expect([agent.state, agent.children, agent.background]).toEqual(["idle", "0", ""]);
  }
  const twins = read([visible("waiting"), visible("waiting", { window_id: "@1", "@sf-window": "@1" }), parkedTab()]).found;
  expect(twins.map((agent) => [agent.state, agent.background])).toEqual([["ambiguous", ""], ["ambiguous", ""]]);
});
test("only a live task's own parking windows are exempt from the unrecognised warning", () => {
  const starting = { "@sf-role": "", "@sf-tab-owner": "" };
  for (const values of [{}, { pane_dead: "1" }, starting])
    expect(read([visible(""), parkedTab(values)]).warnings).toEqual([]);
  for (const values of [
    { session_name: "__sf_tabs_" + "ef".repeat(16) }, { session_name: "__sf_tabs_" + pair + "x" },
    { "@sf-tabs-home": "" }, { "@sf-tabs-home": "$0:@99" }, { window_panes: "2" }, { pane_start_path: "/other" },
    { "@sf-task": "main" }, { "@sf-role": "" }, { "@sf-role": "PI" },
    { "@sf-tab-owner": pair + ":1:" + "cd".repeat(16) }, { "@sf-tab-owner": pair + ":456:junk" },
    { ...starting, window_name: "zsh" },
  ])
    expect(read([visible(""), parkedTab(values)]).warnings).toEqual([warning]);
  expect(read([parkedTab()]).warnings).toEqual([warning]);
  expect(read([visible("", { "@sf-pair": "" }), parkedTab({ session_name: "__sf_tabs_" })]).warnings).toEqual([warning]);
  expect(read([visible(""), parkedTab(), record({ window_id: "@5", "@sf-project": "" })]).warnings).toEqual([warning]);
});
test("identity excludes only telemetry, verify checks checkout and pane again", () => {
  const directory = mkdtempSync(join(tmpdir(), "sf-fleet-unit."));
  const name = projects.identity(directory),
    a = new fleet.Agent(
      "$0",
      "@0",
      name,
      "main",
      directory,
      "%0",
      "123",
      "0",
      "ab".repeat(16) + ":123:aB3xYz",
      "working",
      "3",
    );
  const changed = Object.assign(new fleet.Agent("", "", "", "", ""), a, { state: "done", children: "0" });
  expect(a.identity).toEqual(changed.identity);
  changed.context = "stale";
  expect(a.identity).not.toEqual(changed.identity);
  const checkout = spyOn(projects, "checkout").mockReturnValue(directory);
  const rec = record({
    "@sf-root": directory,
    "@sf-project": name,
    session_name: name,
    pane_start_path: directory,
  });
  const spy = server([rec]);
  try {
    fleet.verify(["tmux"], a, store, {});
    expect(checkout).toHaveBeenCalledWith(directory, "main", store, {}, false);
    rec.set("@sf-state", "done");
    fleet.verify(["tmux"], a, store, {});
    rec.set("@sf-context", "stale");
    expect(() => fleet.verify(["tmux"], a, store, {})).toThrow("changed; reopen");
    expect(() =>
      fleet.verify(["tmux"], new fleet.Agent("$0", "@0", name, "main", directory + "/missing"), store, {}),
    ).toThrow("missing checkout");
    expect(spy).toHaveBeenCalled();
  } finally {
    checkout.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
test("switch checks IDs inside the command queue and rejects interpolation", () => {
  const spy = server([]);
  spy.mockReturnValue({ status: 0, stdout: "", stderr: "" } as never);
  const agent = fleet.lead(new fleet.Agent("$0", "@0", project, "main", root), [record()], store);
  fleet.switchAgent(["tmux", "-S", "/disposable"], agent, "/dev/ttys000", {});
  const args = spy.mock.calls.at(-1)![1] as string[];
  expect(args).toContain("$0:@0.%0");
  expect(args.join(" ")).toContain("#{==:#{@sf-context}," + agent.context + "}");
  expect(args).toContain("switch-client -c '/dev/ttys000' -t '$0:@0'");
  expect(() => fleet.switchAgent(["tmux"], agent, "bad'client", {})).toThrow("unsupported tmux client");
  const invalid = Object.assign(new fleet.Agent("", "", "", "", ""), agent, { project: "x,#{evil}" });
  expect(() => fleet.switchAgent(["tmux"], invalid, "/dev/tty", {})).toThrow("changed; reopen");
  spy.mockReturnValue({ status: 0, stdout: "stale\n" } as never);
  expect(() => fleet.switchAgent(["tmux"], agent, "/dev/tty", {})).toThrow("changed; reopen");
});
test("fleet shows lead and Active separately on wide screens, with compact summaries on narrow ones", () => {
  const make = (state: string, children: string, task: string) =>
    new fleet.Agent("$0", "@1", project, task, root, "", "", "", "", state, children);
  const found = [make("waiting", "3", "retry"), make("error", "0", "main"), make("done", "-", "docs"),
    make("working", "1", "check"), make("ambiguous", "-", "inspect"), make("missing", "-", "setup")];
  const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");
  const wide = fleet.pickerRows(found, 76);
  expect(plain(wide.heading!)).toMatch(/^Lead +Project \/ task +Active$/);
  expect(plain(wide.lines[0]).split("\n")[0]).toMatch(/^\? needs you +billing-api \/ retry +3$/);
  expect(plain(wide.lines[2]).split("\n")[0]).toMatch(/^● lead done +billing-api \/ docs +\?$/);
  expect(wide.lines[0]).toContain("38;2;250;179;135m? needs you");
  expect(wide.lines[1]).toContain("38;2;243;139;168m⊗ error");
  expect(wide.lines[2]).toContain("38;2;148;226;213m● lead done");
  expect(wide.lines[3]).toContain("38;2;249;226;175m◐ working");
  const narrow = fleet.pickerRows(found, 52);
  expect(narrow.heading).toBeUndefined();
  expect(plain(narrow.lines[0])).toMatch(/^retry · billing-api +waiting for you · 3 active\n/);
  expect(plain(narrow.lines[2])).toContain("? active · lead done");
  expect(narrow.lines[4]).toContain("38;2;250;179;135mambiguous Pi pane");
  expect(narrow.lines[5]).toContain("38;2;250;179;135mmissing Pi pane");
});
test("fleet rows name parked activity separately from the lead and its active count", () => {
  const make = (state: string, children: string, background: string) =>
    new fleet.Agent("$0", "@1", project, "retry", root, "", "", "", "", state, children, background);
  const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");
  const found = [make("idle", "0", "waiting"), make("idle", "0", "error"), make("working", "2", "working"), make("idle", "0", "")];
  const wide = fleet.pickerRows(found, 76).lines;
  const [top, below] = plain(wide[0]).split("\n");
  expect(top).toMatch(/^○ lead idle +billing-api \/ retry +0$/);
  expect(below).toMatch(/^\? parked tab waiting +[0-9a-f]{4} · /);
  expect(below.indexOf(project.slice(-4))).toBe(top.indexOf("billing-api"));
  expect(wide[0]).toContain("38;2;250;179;135m? parked tab waiting");
  expect(wide[1]).toContain("38;2;243;139;168m⊗ parked tab error");
  expect(plain(wide[2])).toMatch(/^◐ working .* 2\n◐ parked tab working /);
  expect(plain(wide[3])).toMatch(/^○ idle .*\n {21}[0-9a-f]{4}/);
  const compact = fleet.pickerRows(found, 52).lines;
  expect(plain(compact[0])).toMatch(/^retry · billing-api +parked tab waiting · lead idle\n/);
  expect(compact[1]).toContain("38;2;243;139;168mparked tab error · lead idle");
  expect(plain(compact[3])).toMatch(/^retry · billing-api +idle\n/);
  expect(plain(fleet.pickerRows(found, 32).lines[0]).split("\n")[1]).toBe("parked tab waiting · lead idle");
  const [parked, , , quiet] = fleet.rows(found);
  expect(parked).toBe(quiet + "  parked tab waiting");
});
test("the picker lists urgent parked tabs first and still returns the chosen task", () => {
  const make = (task: string, state: string, background = "") =>
    new fleet.Agent("$0", "@1", project, task, root, "", "", "", "", state, "0", background);
  const found = [make("quiet", "idle"), make("busy", "idle", "working"), make("asks", "idle", "waiting"),
    make("fails", "working", "error"), make("blocked", "waiting")];
  const which = spyOn(Bun, "which").mockReturnValue("/bin/fzf"),
    pick = spyOn(picker, "pick").mockReturnValue([0, false]);
  try {
    expect(fleet.pick(found, {})).toBe(found[2]);
    const order = pick.mock.calls[0][3].map((line) => /asks|fails|blocked|quiet|busy/.exec(line)?.[0]);
    expect(order).toEqual(["asks", "fails", "blocked", "quiet", "busy"]);
    expect(found[0].task).toBe("quiet");
  } finally {
    which.mockRestore();
    pick.mockRestore();
  }
});
test("text listing retains headers, repr and bounded children formatting", () => {
  const agent = fleet.lead(new fleet.Agent("$0", "@0", project, "main", root), [record()], store);
  expect(fleet.rows([agent])[0]).toContain("working           3  main");
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    fleet.show([]);
    expect(log).toHaveBeenCalledWith("No live Source First tasks.");
    fleet.show([agent]);
    expect(log).toHaveBeenCalledWith("LEAD         ACTIVE  TASK · CHECKOUT · PROJECT");
  } finally {
    log.mockRestore();
  }
});
