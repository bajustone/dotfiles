import { afterEach, expect, test, spyOn } from "bun:test";
import subprocess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as closing from "./closing.ts";
import * as fleet from "./fleet.ts";
import * as picker from "./picker.ts";
import * as restore from "./restore.ts";
let run: ReturnType<typeof spyOn> | undefined;
// Noting what is open is tested with a real server in tests/source-restore.py.
let noted = spyOn(restore, "remember").mockReturnValue(undefined);
afterEach(() => {
  noted.mockClear();
  run?.mockRestore();
});
test("descendants visits process children in order and terminates even with a cyclic snapshot", () => {
  run = spyOn(subprocess, "spawnSync").mockReturnValue({
    status: 0,
    stdout: "11 1\n12 11\n13 12\n11 13\n99 1\n",
  } as never);
  expect(closing.descendants(["11"])).toEqual(["11", "12", "13"]);
});
test("unsaved inspects literal runtime paths, child Neovims, bounded queries and malformed replies", () => {
  const directory = mkdtempSync(join(tmpdir(), "sf-unsaved.[literal]."));
  for (const name of ["nvim.11.0", "nvim.12.0", "nvim.13.0", "nvim.14.0", "nvim.15.0", "nvim.16.0"])
    writeFileSync(join(directory, name), "");
  const spy = spyOn(subprocess, "spawnSync").mockImplementation((command, args?) => {
    if (command === "ps") return { status: 0, stdout: "12 11\n13 11\n14 11\n15 11\n16 11\n" } as never;
    const socket = (args as string[])[1];
    if (socket.endsWith(".11.0")) return { status: 0, stdout: '["/tmp/notes.txt", ""]', stderr: "" } as never;
    if (socket.endsWith(".12.0")) return { status: 0, stdout: "", stderr: '["/other/file.txt"]' } as never;
    if (socket.endsWith(".13.0")) return { status: 1, stdout: "bad json", stderr: "" } as never;
    if (socket.endsWith(".14.0"))
      return { status: null, stdout: "", stderr: "", error: new Error("timeout") } as never;
    if (socket.endsWith(".15.0")) return { status: 0, stdout: '"not an array"', stderr: "" } as never;
    return { status: 0, stdout: "[123]", stderr: "" } as never;
  });
  run = spy;
  try {
    expect(closing.unsaved({ nvim: "/stub/nvim" }, ["11"], { XDG_RUNTIME_DIR: directory })).toEqual([
      ["notes.txt", "unnamed buffer", "file.txt"],
      4,
    ]);
    for (const call of spy.mock.calls.filter(([cmd]) => cmd !== "ps")) {
      expect(call[2]).toMatchObject({ timeout: 2000, stdio: ["ignore", "pipe", "pipe"] });
      expect(call[1]).toContain(closing.UNSAVED);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("losses prioritizes unsaved files, owned activity and non-shell commands", () => {
  const directory = mkdtempSync(join(tmpdir(), "sf-losses."));
  writeFileSync(join(directory, "nvim.11.0"), "");
  const spy = spyOn(subprocess, "spawnSync").mockImplementation((command, args?) => {
    if (command === "ps") return { status: 0, stdout: "" } as never;
    if (command === "/stub/nvim")
      return { status: 0, stdout: '["/tmp/private\\u001b.txt"]', stderr: "" } as never;
    return {
      status: 0,
      stdout: "0\t11\tPI\tpi\t\t\n0\t12\tSOURCE\tnvim\t\t\n0\t13\t\tzsh\t\t\n0\t14\t\tmake\t\t\n0\t15\t\tmake\t\t\n1\t16\t\tdead\t\t\n",
      stderr: "",
    } as never;
  });
  run = spy;
  const agents = spyOn(fleet, "agents").mockReturnValue([
    new fleet.Agent("$0", "@0", "p", "main", directory, "", "", "", "", "working", "3"),
    new fleet.Agent("$0", "@1", "p", "docs", directory, "", "", "", "", "waiting", "0"),
    new fleet.Agent("$1", "@2", "q", "other", directory, "", "", "", "", "working", "1"),
  ]);
  try {
    const lines = closing.losses(["tmux"], { nvim: "/stub/nvim" }, "$0", directory, "/store", {
      XDG_RUNTIME_DIR: directory,
    });
    expect(lines.map(([, text]) => text)).toEqual([
      "Not saved: private\\x1b.txt",
      "Stops Pi, working in main · 3 active",
      "Stops Pi, waiting for you in docs",
      "Active child jobs may continue.",
      "Also stops: make",
      ...drafts.slice(0, 1),
      "Neovim opens without the files it shows now.",
      ...drafts.slice(1),
    ]);
    spy.mockReturnValue({ status: 0, stdout: "1\t11\tPI\tpi\n", stderr: "" } as never);
    expect(closing.losses(["tmux"], {}, "$0", directory, "/store", {})).toEqual([]);
  } finally {
    agents.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
const back = "The rest comes back when you open this project again.";
const drafts = ["Unsent Pi drafts are lost. Conversations, branches and saved files stay.", back];
function lossesWith(...leads: [task: string, state: string, children: string][]) {
  run = spyOn(subprocess, "spawnSync").mockImplementation(
    (command) => ({ status: 0, stdout: command === "ps" ? "" : "0\t11\tPI\tpi\n", stderr: "" }) as never,
  );
  const agents = spyOn(fleet, "agents").mockReturnValue(
    leads.map(
      ([task, state, children], i) =>
        new fleet.Agent("$0", `@${i}`, "p", task, "/root", "", "", "", "", state, children),
    ),
  );
  try {
    return closing
      .losses(["tmux"], {}, "$0", "/root", "/store", { XDG_RUNTIME_DIR: "/does-not-exist" })
      .map(([, text]) => text);
  } finally {
    agents.mockRestore();
    run.mockRestore();
  }
}
test("losses counts children that outlive a finished lead without claiming they stop", () => {
  for (const state of ["done", "stopped", "idle", "error"]) {
    expect(lossesWith(["main", state, "2"])).toEqual([
      `Stops Pi, lead ${state} in main · 2 active`,
      "Active child jobs may continue.",
      ...drafts,
    ]);
    expect(lossesWith(["main", state, "0"])).toEqual(drafts);
  }
  expect(lossesWith(["main", "done", "2"], ["docs", "working", "1"], ["api", "idle", "0"])).toEqual([
    "Stops Pi, lead done in main · 2 active",
    "Stops Pi, working in docs · 1 active",
    "Active child jobs may continue.",
    ...drafts,
  ]);
});
test("losses reports an unknown child count as unknown, neither zero nor active", () => {
  for (const state of ["done", "stopped", "idle", "error"])
    expect(lossesWith(["main", state, "-"])).toEqual(["Child activity unknown in main", ...drafts]);
  expect(lossesWith(["main", "working", "-"], ["docs", "waiting", "-"], ["api", "done", "3"])).toEqual([
    "Stops Pi, working in main",
    "Stops Pi, waiting for you in docs",
    "Stops Pi, lead done in api · 3 active",
    "Active child jobs may continue.",
    "Child activity unknown in main, docs",
    ...drafts,
  ]);
  for (const state of ["missing", "exited", "ambiguous", "unavailable"])
    expect(lossesWith(["main", state, "-"])).toEqual(drafts);
});
test("close asks again when a finished lead's remaining children change", () => {
  run = spyOn(subprocess, "spawnSync").mockImplementation(
    (command, args?) =>
      ({
        status: 0,
        stdout: command !== "ps" && (args as string[]).includes("list-panes") ? "0\t11\tPI\tpi\n" : "",
        stderr: "",
      }) as never,
  );
  const lead = new fleet.Agent("$0", "@0", "p", "main", "/root", "", "", "", "", "done", "0");
  const agents = spyOn(fleet, "agents").mockReturnValue([lead]);
  const later = ["2", "-"];
  const confirm = spyOn(picker, "confirm").mockImplementation(() => {
    lead.children = later.shift() ?? lead.children;
    return true;
  });
  try {
    expect(
      closing.close(["tmux"], {}, "$0", "/root", "/store", { XDG_RUNTIME_DIR: "/does-not-exist" }, "project", false, false),
    ).toBe(true);
    expect(confirm.mock.calls.map(([, , , lines]) => lines[0][1])).toEqual([
      drafts[0],
      "Stops Pi, lead done in main · 2 active",
      "Child activity unknown in main",
    ]);
  } finally {
    agents.mockRestore();
    confirm.mockRestore();
  }
});
test("close asks again on changed losses, names current/last session, cancels without killing", () => {
  const spy = spyOn(subprocess, "spawnSync").mockImplementation((command, args?) => {
    if (command === "ps") return { status: 0, stdout: "" } as never;
    return {
      status: 0,
      stdout: (args as string[]).includes("list-panes") ? "0\t11\tPI\tpi\n" : "",
      stderr: "",
    } as never;
  });
  run = spy;
  const a = new fleet.Agent("$0", "@0", "p", "main", "/root", "", "", "", "", "working", "0");
  const agents = spyOn(fleet, "agents").mockReturnValue([a]);
  const confirm = spyOn(picker, "confirm").mockImplementation(() => {
    a.children = "2";
    return true;
  });
  try {
    expect(
      closing.close(
        ["tmux"],
        {},
        "$0",
        "/root",
        "/store",
        { XDG_RUNTIME_DIR: "/does-not-exist" },
        "project",
        true,
        true,
      ),
    ).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0][3].at(-1)![1]).toContain("last one");
    const args = spy.mock.calls.at(-1)![1] as string[];
    expect(args.find((arg) => arg.startsWith("if-shell -F"))).toContain(
      "set-option -t '$0:' detach-on-destroy off ; kill-session -t '$0'",
    );
    confirm.mockReturnValue(false);
    const count = spy.mock.calls.filter(([, args]) => (args as string[]).includes("if-shell")).length;
    expect(
      closing.close(
        ["tmux"],
        {},
        "$0",
        "/root",
        "/store",
        { XDG_RUNTIME_DIR: "/does-not-exist" },
        "project",
        true,
        false,
      ),
    ).toBe(false);
    expect(confirm.mock.calls.at(-1)![3].at(-1)![1]).toContain("moves to another open one");
    expect(spy.mock.calls.filter(([, args]) => (args as string[]).includes("if-shell"))).toHaveLength(count);
  } finally {
    agents.mockRestore();
    confirm.mockRestore();
  }
});
test("programs that keep their contents lose nothing, and an editor that fails to is not trusted", () => {
  let answer = "kept";
  const spy = spyOn(subprocess, "spawnSync").mockImplementation((command, args?) => {
    if (command === "ps") return { status: 0, stdout: "" } as never;
    if (command === "/stub/nvim") return { status: 0, stdout: answer, stderr: "" } as never;
    const target = (args as string[])[(args as string[]).indexOf("-t") + 1];
    return {
      status: 0,
      stdout: target.startsWith("=__sf_tabs_") ? "0\t21\tPI-PARKED\tpi\t1\t\n" : "0\t11\tPI\tpi\t1\t\n0\t12\tSOURCE\tnvim\t1\t/run/nvim.12.0\n",
      stderr: "",
    } as never;
  });
  run = spy;
  const agent = new fleet.Agent("$0", "@0", "p", "main", "/root", "", "", "", "", "idle", "0", "working");
  const agents = spyOn(fleet, "agents").mockReturnValue([agent]);
  const losses = () =>
    closing
      .losses(["tmux"], { nvim: "/stub/nvim" }, "$0", "/root", "/store", { XDG_RUNTIME_DIR: "/does-not-exist" }, ["__sf_tabs_" + "a".repeat(32)])
      .map(([, text]) => text);
  try {
    expect(losses()).toEqual(["Stops another Pi tab, working in main", back]);
    expect(spy.mock.calls.find(([command]) => command === "/stub/nvim")![1]).toEqual([
      "--server", "/run/nvim.12.0", "--remote-expr", "v:lua.SourceFirstKeep()",
    ]);
    answer = "failed";
    expect(losses()).toContain("Neovim opens without the files it shows now.");
  } finally {
    agents.mockRestore();
  }
});
test("close notes what is open, then ends the session and only its own Pi tabs", () => {
  const own = "__sf_tabs_" + "a".repeat(32);
  const spy = spyOn(subprocess, "spawnSync").mockImplementation(
    (_command, args?) =>
      ({ status: 0, stdout: (args as string[]).includes("display-message") && !(args as string[]).includes("if-shell") ? own + " odd;name \n" : "", stderr: "" }) as never,
  );
  run = spy;
  expect(closing.close(["tmux"], {}, "$0", "/root", "/store", {}, "project", false, false)).toBe(true);
  expect(noted.mock.calls.map(([, , names]) => names)).toEqual([["project"]]);
  const kills = spy.mock.calls.map(([, args]) => args as string[]).filter((args) => args.includes("kill-session"));
  expect(kills).toEqual([["-N", "kill-session", "-t", "=" + own]]);
});
test("exited sessions need no confirmation; invalid names, IDs and stale queue fail closed", () => {
  const spy = spyOn(subprocess, "spawnSync").mockReturnValue({ status: 0, stdout: "", stderr: "" } as never);
  run = spy;
  const confirm = spyOn(picker, "confirm").mockReturnValue(true);
  try {
    expect(closing.close(["tmux"], {}, "$0", "/root", "/store", {}, "project", false, false)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    for (const name of ["bad'name", "bad\n", "__sf_tabs_" + "a".repeat(32)])
      expect(() => closing.close(["tmux"], {}, "$0", "/root", "/store", {}, name, false, false)).toThrow(
        "unsupported session name",
      );
    expect(() => closing.close(["tmux"], {}, "$0';evil", "/root", "/store", {}, "project", false, false)).toThrow(
      "session changed",
    );
    spy.mockImplementation(
      (_command, args?) =>
        ({ status: 0, stdout: (args as string[]).includes("if-shell") ? "stale\n" : "" }) as never,
    );
    expect(() => closing.close(["tmux"], {}, "$0", "/root", "/store", {}, "project", false, false)).toThrow(
      "session changed",
    );
  } finally {
    confirm.mockRestore();
  }
});
