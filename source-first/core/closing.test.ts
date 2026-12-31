import { afterEach, expect, test, spyOn } from "bun:test";
import subprocess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as closing from "./closing.ts";
import * as fleet from "./fleet.ts";
import * as picker from "./picker.ts";
let run: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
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
      stdout: "0\t11\tPI\tpi\n0\t12\tSOURCE\tnvim\n0\t13\t\tzsh\n0\t14\t\tmake\n0\t15\t\tmake\n1\t16\t\tdead\n",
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
      "Also stops: make",
      "Unsent Pi drafts are lost. Conversations, branches and saved files stay.",
    ]);
    spy.mockReturnValue({ status: 0, stdout: "1\t11\tPI\tpi\n", stderr: "" } as never);
    expect(closing.losses(["tmux"], {}, "$0", directory, "/store", {})).toEqual([]);
  } finally {
    agents.mockRestore();
    rmSync(directory, { recursive: true, force: true });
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
test("close refuses parked tabs before confirmation and in the final tmux queue", () => {
  const spy = spyOn(subprocess, "spawnSync").mockReturnValue({ status: 0, stdout: "1\n" } as never);
  run = spy;
  const confirm = spyOn(picker, "confirm").mockReturnValue(true);
  const close = () => closing.close(["tmux"], {}, "$0", "/root", "/store", {}, "project", false, false);
  try {
    expect(close).toThrow("this session has parked Pi tabs");
    expect(confirm).not.toHaveBeenCalled();
    expect(spy.mock.calls).toHaveLength(1);
    expect(spy.mock.calls[0][1]).toContain("display-message");
    spy.mockImplementation(
      (_command, args?) =>
        ({ status: 0, stdout: (args as string[]).includes("if-shell") ? "parked\n" : "" }) as never,
    );
    expect(close).toThrow("this session has parked Pi tabs");
  } finally {
    confirm.mockRestore();
  }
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
