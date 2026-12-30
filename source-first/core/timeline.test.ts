import { expect, test, mock, spyOn } from "bun:test";
import subprocess from "node:child_process";
import fs from "node:fs";
import type { Comparison, HistoryRow, HistoryView } from "./activity.ts";
import { width } from "./picker.ts";
import { showTimeline } from "./timeline.ts";

const row = (id: number, values: Partial<HistoryRow> = {}): HistoryRow => ({
  id, at: Date.UTC(2025, 11, 30, 14, id), kind: "lead", state: "done",
  project: "source-first-123456789abc", task: "main", ...values,
});
const view = (...rows: HistoryRow[]): HistoryView => ({ enabled: true, rows });
const check = row(4, {
  kind: "check", state: "passed", task: "ship", count: 0, failed: 0, runner: "bun",
  project: "source-first-abcdef012345", session: "0ff4f7a2-9816-4608-9b20-b7490ab30842",
  entry: "5518c17f", ref: "c7e21e95", freshness: "matched", digest: "ab".repeat(32),
});

type Input = string | (() => string);

async function popup(
  input: Input[],
  load: () => HistoryView,
  compare: Parameters<typeof showTimeline>[1] = () => "unverified",
  size: () => string = () => "24 100",
) {
  const streams = [process.stdin, process.stdout];
  const descriptors = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, "isTTY"));
  for (const stream of streams) Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
  const writes: string[] = [];
  const output = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    writes.push(String(chunk));
    return true;
  });
  const stty = spyOn(subprocess, "spawnSync").mockImplementation((command, args?) => {
    expect(command).toBe("stty");
    const option = (args as string[])[0];
    return { status: 0, stdout: option === "size" ? size() : "saved-tty\n" } as never;
  });
  let readAt = 0;
  const read = spyOn(fs, "readSync").mockImplementation((_fd, buffer) => {
    const next = input[readAt++] ?? "q";
    return Buffer.from(typeof next === "function" ? next() : next).copy(buffer as Buffer);
  });
  try {
    await showTimeline(load, compare);
  } finally {
    read.mockRestore();
    output.mockRestore();
    const calls = stty.mock.calls;
    stty.mockRestore();
    for (const [i, stream] of streams.entries()) {
      const descriptor = descriptors[i];
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else Reflect.deleteProperty(stream, "isTTY");
    }
    expect(calls[0]?.[1]).toEqual(["-g"]);
    expect(calls.at(-1)?.[1]).toEqual(["saved-tty"]);
    expect(writes[0]).toBe("\x1b[?1049h\x1b[?25l\x1b[?2004h");
    expect(writes.at(-1)).toEndWith("\x1b[?2004l\x1b[?25h\x1b[?1049l");
  }
  return writes.filter((screen) => screen.startsWith("\x1b[H"))
    .map((screen) => screen.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""));
}

test("timeline freezes newest-first observations and keeps the selected identity across reload", async () => {
  const selected = row(2, { project: check.project, entry: "c2e522f1" });
  const stored = view(row(3), selected, row(1));
  const load = mock(() => stored);
  const frames = await popup([
    "\x1b", "[B", () => { selected.entry = "0011ffbb"; return "\r"; },
    () => { stored.rows.unshift(row(4)); return "r"; }, "\x1b", "", "q",
  ], load);
  expect(load).toHaveBeenCalledTimes(2);
  expect(frames[0]).toMatch(/▎12-30 14:03:00  Lead done +source-first \/ main · 89abc/);
  expect(frames[0]).toMatch(/12-30 14:02:00  Lead done +source-first \/ main · 12345/);
  expect(frames.some((frame) => frame.includes("Entry: c2e522f1"))).toBe(true);
  expect(frames.some((frame) => frame.includes("Entry: 0011ffbb"))).toBe(true);
  expect(frames.at(-1)).toMatch(/▎12-30 14:02:00  Lead done +source-first \/ main · 12345/);
  expect(frames[0]).toContain("Not live · UTC");
});

test("refresh after clear closes a reused row's detail and idle ticks don't spawn stty", async () => {
  const stored = view(row(1));
  let sizes = 0;
  const frames = await popup(["\r", "", "", () => { stored.rows = [row(1, { task: "new" })]; return "r"; }, "q"],
    () => stored, undefined, () => { sizes++; return "24 100"; });
  expect(sizes).toBe(1);
  expect(frames.at(-1)).toContain("source-first / new");
  expect(frames.at(-1)).not.toContain("Project:");
});

test("navigation, refresh and quit cancel slow comparisons; late replies stay hidden", async () => {
  const signals: AbortSignal[] = [];
  const replies: ((value: Comparison) => void)[] = [];
  const frames = await popup(["v", "j", "kv", "r", "v", () => {
    replies[0]("matched");
    replies[1]("stale");
    return "";
  }, "", "", "q"], () => view(check, row(3)), (_, signal) => {
    signals.push(signal);
    return new Promise<Comparison>((resolve) => replies.push(resolve));
  });
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);
  expect(frames.some((frame) => frame.includes("Saved check comparison:"))).toBe(false);
  replies[2]("unverified");
});

test("timeline filters project, task, kind, state and investigation references; Escape cancels edits", async () => {
  const query = "/abcdef SHIP check passed 5518c17f c7e21e95 0ff4f7a2";
  const frames = await popup([query, "\r", "\r", "/nomatch", "\x1b", "", "\r", "q"], () => view(check, row(3)));
  expect(frames[1]).toContain("1/2 saved");
  expect(frames[1]).not.toContain("123456789abc");
  expect(frames.some((frame) => frame.includes("No matching observations"))).toBe(true);
  expect(frames.at(-1)).toContain(`Session: ${check.session}`);
  expect(frames.at(-1)).toContain(`Entry: ${check.entry}`);
  expect(frames.at(-1)).toContain(`Reference: ${check.ref}`);
  expect(frames.at(-1)).not.toContain(check.digest!);
});

test("timeline distinguishes reported zero, missing child data, and check outcomes as of completion", async () => {
  const frames = await popup(["\r", "\rj\r", "\rj\r", "q"], () => view(
    check, row(3, { kind: "fleet", state: "partial", count: 0, omitted: 2 }),
    row(2, { kind: "fleet", state: "unknown" }),
  ));
  expect(frames[1]).toContain("Check result as of completion only.");
  expect(frames[1]).toContain("Evidence at completion: matched");
  expect(frames[1]).toContain("Saved outcomes are not approvals.");
  expect(frames[2]).toContain("Active children reported: 0 (partial)");
  expect(frames[2]).toContain("Children omitted: 2");
  expect(frames[3]).toContain("Active children: unavailable");
  expect(frames[3]).not.toContain("children reported: 0");
});

test("timeline compares saved evidence only on v and suppresses replies after navigation or refresh", async () => {
  const compare = mock((input: HistoryRow): Comparison => {
    expect(input).toEqual(check);
    return compare.mock.calls.length < 3 ? "matched" : "other checkout";
  });
  const frames = await popup([
    "\x1b[200~v\x1b[201~", "v", "j", "v", "kv", "r", "v", "", "j", "v", "jv", "q",
  ], () => view(check, row(3), row(2, { ...check, id: 2, digest: undefined })), compare);
  expect(compare).toHaveBeenCalledTimes(3);
  expect(frames.filter((frame) => frame.includes("no rerun")).length).toBe(3);
  expect(frames.some((frame) => frame.includes("Saved check comparison: matched"))).toBe(false);
  expect(frames.filter((frame) => frame.includes("Saved check comparison: other checkout"))).toHaveLength(1);
  expect(frames.at(-1)).toContain("No comparable saved evidence");
});

test("timeline redraws on resize and clamps page movement without overfilling the terminal", async () => {
  let dimensions = "10 42";
  const frames = await popup([
    "\x1b[6~", () => { dimensions = "6 25"; process.emit("SIGWINCH"); return ""; }, "\x1b[5~", "q",
  ], () => view(...Array.from({ length: 8 }, (_, i) => row(8 - i, { task: "a-long-running-feature-task" }))),
  undefined, () => dimensions);
  expect(frames[0]).toContain("source-first / a-long");
  expect(frames[1]).toContain("▎12-30 14:06");
  expect(frames.at(-2)).toContain("▎12-30 14:06");
  expect(frames.at(-1)).toContain("▎12-30 14:07");
  for (const frame of frames.slice(-2)) {
    const lines = frame.split("\r\n");
    expect(lines).toHaveLength(6);
    expect(lines.every((line) => width(line) <= 24)).toBe(true);
  }
});

test("timeline handles empty and unavailable snapshots and keeps history visible with recording off", async () => {
  let loads = 0;
  const frames = await popup(["r", "\r", "r", "r", "q"], () => {
    if (++loads === 1) return view();
    if (loads === 2) return { enabled: false, rows: [row(1)] };
    if (loads === 3) return { enabled: false, rows: [] };
    throw new Error("private store path");
  });
  expect(frames[0]).toContain("No saved observations yet.");
  expect(frames[1]).toContain("Recording off");
  expect(frames[1]).toContain("source-first / main · 89abc");
  expect(frames[2]).toContain("Project: source-first-123456789abc");
  expect(frames[3]).toContain("Recording is off; no saved observations.");
  expect(frames[4]).toContain("Activity history unavailable.");
  expect(frames[4]).not.toContain("private store path");
  await expect(popup([() => { throw new Error("read failed"); }], () => view())).rejects.toThrow("read failed");
});
