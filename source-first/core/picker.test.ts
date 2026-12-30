import { afterEach, describe, expect, test, spyOn } from "bun:test";
import subprocess from "node:child_process";
import * as picker from "./picker.ts";
import { Agent } from "./fleet.ts";

const root = "/tmp/billing-api";
const agents = [
  new Agent("$0", "@0", "project", "receipts", root, "", "", "", "", "working", "0"),
  new Agent("$0", "@1", "project", "retries", root, "", "", "", "", "waiting", "0"),
];
const roots = new Map([[root, "open"]]);
const env = { PATH: process.env.PATH, FZF_DEFAULT_OPTS: "--select-1", FZF_DEFAULT_OPTS_FILE: "/bad" };
let run: ReturnType<typeof spyOn> | undefined;
let which: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  run?.mockRestore();
  which?.mockRestore();
});
function fake(stdout = "\0" + "0\0", status = 0) {
  which = spyOn(Bun, "which").mockReturnValue("/bin/fzf");
  const result = { stdout, stderr: "", status, signal: null, pid: 1, output: [] };
  const original = subprocess.spawnSync;
  const queue: Partial<typeof result>[] = [];
  const spy = spyOn(subprocess, "spawnSync").mockImplementation((command, args?, options?) => {
    if (command === "stty")
      return original(command, args as string[], options as subprocess.SpawnSyncOptions) as never;
    return (queue.shift() ?? result) as never;
  });
  run = spy;
  return { result, spy, queue };
}
describe("picker row hierarchy and owned activity", () => {
  test("project rows include tasks and telemetry rather than inferred lead activity", () => {
    const row = picker.entries(roots, agents, 86)[0];
    for (const label of [
      "billing-api",
      "1 working",
      "1 waiting for you",
      "2 tasks · receipts / retries · /tmp/billing-api",
    ])
      expect(row).toContain(label);
    expect(picker.activity([])[0]).toBe("status unavailable");
    const stopped = { state: "stopped", children: "1", root, task: "receipts" },
      done = { state: "done", children: "2", root, task: "retries" };
    expect(picker.entries(roots, [stopped], 60)[0]).toContain("1 active · lead stopped");
    expect(picker.activity([stopped, done])[0]).toBe("3 active · 1 lead stopped · 1 lead done");
    expect(picker.activity([stopped, agents[1]])).toEqual([
      "1 waiting for you · 1 active · 1 lead stopped",
      "#fab387",
    ]);
    done.children = "-";
    expect(picker.activity([stopped, done])[0]).toStartWith("1+ active");
    expect(picker.activity([done])[0]).toBe("? active · lead done");
    done.children = "0";
    expect(picker.activity([done])[0]).toBe("done");
    expect(picker.entries(new Map([[root, "git"]]), [], 86)[0]).toContain("not open");
    expect(picker.entries(roots, [], 86)[0]).toContain("Task details unavailable");
    expect(picker.activity([{ state: "missing", children: "-" }])[0]).toBe("status unavailable");
  });
  test("labels escape controls and bidi, preserve Unicode cell widths and repr", () => {
    expect(picker.safe("a\x1b[31m\n\t\u202eb")).toBe("a\\x1b[31m\\n\\t\\u202eb");
    expect(picker.safe("\u200d\0\ud800")).toBe("\\u200d\\x00\\ud800");
    expect(picker.width(picker.fit("项目名字abcdefgh", 9))).toBeLessThanOrEqual(9);
    expect(picker.width(picker.sides("项目".repeat(20), "working", 50))).toBe(50);
    expect(picker.width("e\u0301")).toBe(1);
    expect(picker.fit("abc", 0)).toBe("");
    expect(picker.fit("项目", 1)).toBe("…");
    expect(picker.repr("a'b")).toBe('"a\'b"');
    expect(picker.repr("a\n\x1bb")).toBe("'a\\n\\x1bb'");
  });
});
test("modal ignores hostile fzf defaults and maintains bindings, footer and row IDs", () => {
  const { spy } = fake();
  expect(picker.choose(roots, agents, env, true)).toEqual([root, false]);
  const [command, args, options] = spy.mock.calls.at(-1)!;
  expect(command).toBe("fzf");
  expect(args).toContain("--highlight-line");
  expect(args).toContain("--read0");
  expect(args!.some((arg) => arg.startsWith("--bind=double-click:ignore,"))).toBe(true);
  expect(options!.env).toEqual({ PATH: env.PATH });
  expect(args!.join(" ")).toContain("Ghostty  /  tmux sessions");
  expect(picker.choose(roots, agents, env)[0]).toBe(root);
  const footer = spy.mock.calls.at(-1)![1]!.find((arg) => arg.startsWith("--footer="))!;
  expect(footer).toContain("Ctrl-E");
  expect(footer).not.toContain("Ctrl-S p");
});
test("rejects every unknown or malformed selection", () => {
  const { result } = fake();
  for (const value of ["99\0", "0\0junk", "0\n", "/tmp/billing-api\0", "00\0", "-1\0"]) {
    result.stdout = "\0" + value;
    expect(() => picker.choose(roots, agents, env)).toThrow("unknown project selection");
  }
});
test("final query wins a race with Enter; moves are respected until typing again, including Ctrl-X", () => {
  const { spy, queue } = fake();
  const two = new Map([...roots, ["/tmp/web-app", "open"]]);
  function select(stdout: string, filter: boolean, sessions = false): [string, boolean] {
    queue.push({ stdout, status: 0 });
    if (filter) queue.push({ stdout: "1\0", status: 0 });
    return picker.choose(two, agents, env, sessions);
  }
  expect(select("web\0" + "0\0", true)[0]).toBe("/tmp/web-app");
  expect(spy.mock.calls.at(-1)![1]).toContain("--filter=web");
  expect(spy.mock.calls.at(-1)![1]).toContain("--nth=2..");
  expect(select("web\0typed\0moved\0" + "0\0", false)[0]).toBe(root);
  expect(select("web\0moved\0typed\0" + "0\0", true)[0]).toBe("/tmp/web-app");
  expect(select("web\0typed\0close\0" + "0\0", true, true)).toEqual(["/tmp/web-app", true]);
  expect(select("web\0typed\0moved\0open\0" + "0\0", false, true)).toEqual([root, false]);
  expect(spy.mock.calls.at(-1)![1]!.join(" ")).toContain("ctrl-x");
  expect(select("\0" + "0\0", false)).toEqual([root, false]);
  expect(spy.mock.calls.at(-1)![1]!.join(" ")).not.toContain("ctrl-x");
});
test("cancel exits only with zero, operational failures are errors", () => {
  const { result } = fake();
  const exit = spyOn(process, "exit").mockImplementation((code) => {
    throw new Error("exit " + code);
  });
  try {
    for (const code of [1, 130]) {
      result.status = code;
      expect(() => picker.choose(roots, agents, env)).toThrow("exit 0");
    }
    result.status = 2;
    expect(() => picker.choose(roots, agents, env)).toThrow("source-first: fzf failed (2)");
  } finally {
    exit.mockRestore();
  }
});
test("ask and confirm have explicit safe acceptance and cancellation semantics", () => {
  const { result, spy } = fake("answer\n\n");
  expect(picker.ask("task", "note", "hint", "ghost", env)).toBe("answer");
  result.status = 130;
  expect(picker.ask("task", "note", "hint", "ghost", env)).toBe("");
  result.status = 0;
  expect(picker.confirm("close session", "name", "place", [["#fab387", "Not saved"]], env)).toBe(true);
  const args = spy.mock.calls.at(-1)![1]!;
  expect(args).toContain("--bind=y:accept,enter:ignore,double-click:ignore");
  expect(args.join(" ")).toContain("Esc back");
  expect(args.join(" ")).not.toContain("Esc close");
  result.status = 1;
  expect(picker.confirm("close", "name", "place", [], env)).toBe(false);
});
