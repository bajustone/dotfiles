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
const ansi = /\x1b\[[0-9;]*[A-Za-z]/g;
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
  raw = false,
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
    .map((screen) => raw ? screen : screen.replace(ansi, ""));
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
  expect(frames[0]).toMatch(/▎12-30 14:03:00 +Lead done +source-first \/ main · 89abc/);
  expect(frames[0]).toMatch(/12-30 14:02:00 +Lead done +source-first \/ main · 12345/);
  expect(frames.some((frame) => frame.includes("Entry: c2e522f1"))).toBe(true);
  expect(frames.some((frame) => frame.includes("Entry: 0011ffbb"))).toBe(true);
  expect(frames.at(-1)).toMatch(/▎12-30 14:02:00 +Lead done +source-first \/ main · 12345/);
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
  expect(frames.some((frame) => /Matched at|STALE NOW|Unverified|Other checkout/.test(frame))).toBe(false);
  replies[2]("unverified");
});

test("timeline filters project, task, kind, state and investigation references; Escape cancels edits", async () => {
  const query = "/abcdef SHIP check passed 5518c17f c7e21e95 0ff4f7a2";
  const frames = await popup([query, "\r", "\r", "/nomatch", "\x1b", "", "\r", "q"], () => view(check, row(3)));
  expect(frames[1]).toContain("1 of 2 saved");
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
  expect(frames[1]).toContain("Evidence: matched at completion");
  expect(frames[1]).toContain("A saved check is not an approval");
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
  expect(frames.filter((frame) => frame.includes("Comparing saved evidence…")).length).toBe(3);
  expect(frames.some((frame) => frame.includes("Matched at"))).toBe(false);
  expect(frames.filter((frame) => frame.includes("Other checkout"))).toHaveLength(1);
  expect(frames.at(-1)).toContain("No comparable saved evidence");
});

test("timeline redraws on resize and clamps page movement without overfilling the terminal", async () => {
  let dimensions = "10 42";
  const frames = await popup([
    "\x1b[6~", () => { dimensions = "6 25"; process.emit("SIGWINCH"); return ""; }, "\x1b[5~", "q",
  ], () => view(...Array.from({ length: 8 }, (_, i) => row(8 - i, { task: "a-long-running-feature-task" }))),
  undefined, () => dimensions);
  expect(frames[0]).toContain("source-first / a-long");
  expect(frames[1]).toContain("▎12-30 14:05");
  expect(frames.at(-2)).toContain("▎12-30 14:05");
  expect(frames.at(-1)).toContain("▎12-30 14:06");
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
  expect(frames[4]).toContain("? saved");
  expect(frames[4]).not.toContain("0 saved");
  expect(frames[4]).not.toContain("private store path");
  await expect(popup([() => { throw new Error("read failed"); }], () => view())).rejects.toThrow("read failed");
});

test("wide timeline renders the metadata columns and highlights visible filter matches", async () => {
  const frames = await popup(["/ship CHECK", "\r", "q"], () => view(check, row(3)), undefined,
    () => "24 145", true);
  const first = frames[0].replace(ansi, "");
  expect(first).toContain("Observed, UTC");
  expect(first).toContain("Recorded with it");
  expect(first).toContain("0 passed, 0 failed · matched at completion");
  expect(first).toMatch(/2 saved, read at \d{2}:\d{2}:\d{2} UTC/);
  expect(first.startsWith("┌")).toBe(true);
  expect(frames[0]).toContain("38;2;205;214;244;48;2;67;56;95mbun check passed");
  expect(frames[1]).toContain("48;2;93;79;138mcheck");
  expect(frames[1]).toContain("48;2;93;79;138mship");
  expect(frames[1].replace(ansi, "")).toContain("/ ship CHECK▏");
  expect(frames[2].replace(ansi, "")).not.toContain("▏");
});

test("compact timeline keeps time, task and project suffix; puts the comparison above saved details", async () => {
  const frames = await popup(["\r", "v", "", "", "\x1b", "", "q"], () => view(check, row(3)),
    () => "stale", () => "17 50");
  const list = frames[0].split("\r\n");
  expect(list[0]).toContain("Not live · UTC");
  expect(list[2]).toContain("▎12-30 14:04:00  bun check passed");
  expect(list[3]).toContain("▎source-first / ship · 12345");
  expect(frames[1]).toContain("Observed: 2025-12-30 14:04:00.000 UTC");
  expect(frames[1]).toContain(`Project: ${check.project}`);
  expect(frames[1]).toContain("Esc back · q close");
  const compared = frames.find((frame) => frame.includes("STALE NOW"))!;
  expect(compared).toMatch(/STALE NOW · \d{2}:\d{2}:\d{2} UTC/);
  expect(compared.indexOf("STALE NOW")).toBeLessThan(compared.indexOf("Observed:"));
  expect(compared).toContain("Evidence: matched at completion");
  expect(frames.at(-1)).not.toContain("STALE NOW");
  expect(frames.at(-1)).toContain("▎12-30 14:04:00");
  for (const frame of frames) {
    const lines = frame.split("\r\n");
    expect(lines).toHaveLength(17);
    expect(lines.every((line) => width(line) <= 49)).toBe(true);
  }
});

test("timeline comparison timestamps are separate from saved evidence and do not turn a failed row green", async () => {
  const failed = { ...check, state: "failed", failed: 2 };
  const compare = mock((): Comparison => {
    if (compare.mock.calls.length === 1) return "matched";
    if (compare.mock.calls.length === 2) return "unverified";
    throw new Error("private checkout path");
  });
  const now = spyOn(Date, "now").mockReturnValue(Date.UTC(2025, 11, 30, 17, 20, 33));
  try {
    const frames = await popup(["v", "", "", "v", "", "", "v", "", "", "q"], () => view(failed), compare,
      () => "24 145", true);
    const matching = frames.find((frame) => frame.includes("Matched at 17:20:33 UTC"))!;
    expect(matching).toContain("38;2;166;227;161;48;2;30;30;46m✓ Matched at 17:20:33 UTC");
    expect(matching).toContain("38;2;243;139;168;48;2;67;56;95mbun check failed");
    expect(matching).toContain("2 failed · matched at completion");
    expect(matching).toContain("This is not an approval");
    expect(frames.some((frame) => frame.includes("Unverified · 17:20:33 UTC"))).toBe(true);
    expect(frames.some((frame) => frame.includes("private checkout path"))).toBe(false);
    expect(failed.state).toBe("failed");
  } finally {
    now.mockRestore();
  }
});

test("workflow 35 refresh drops a removed check and its late answer while keeping the filter with recording off", async () => {
  const kept = row(3, { task: "ship", kind: "tools", state: "held" });
  const released = row(5, { task: "ship", kind: "tools", state: "released" });
  let snapshot = { enabled: false, rows: [check, kept] };
  let deliver!: (value: Comparison) => void, active!: AbortSignal;
  const frames = await popup(["/ship", "\r", "\r", "v", () => {
    snapshot = { enabled: false, rows: [row(6), released, kept] };
    return "r";
  }, () => { deliver("matched"); return ""; }, "", "q"], () => snapshot, (_, signal) => {
    active = signal;
    return new Promise<Comparison>((resolve) => { deliver = resolve; });
  });
  const pending = frames.find((frame) => frame.includes("Comparing saved evidence…"))!;
  expect(pending).toContain("Recording off");
  expect(pending).toContain("bun check passed");
  expect(active.aborted).toBe(true);
  const refreshed = frames.at(-1)!;
  expect(refreshed).toContain("/ ship");
  expect(refreshed).toContain("2 of 3 saved");
  expect(refreshed).toMatch(/▎12-30 14:05:00 +Lead tools released/);
  expect(refreshed).toContain("Lead tools held");
  expect(refreshed).not.toContain("bun check passed");
  expect(frames.some((frame) => frame.includes("Matched at"))).toBe(false);
});

test("timeline does not reveal or match the saved evidence digest", async () => {
  const frames = await popup([`/${check.digest}`, "\r", "q"], () => view(check), undefined, () => "17 50");
  expect(frames.at(-1)).toContain("No matching observations.");
  expect(frames[0]).not.toContain(check.digest!);
});

test("canceling a filter edit restores the prior visible row and query", async () => {
  const rows = Array.from({ length: 9 }, (_, i) => row(9 - i, { task: i === 0 ? "other" : "ship" }));
  const frames = await popup(["/ship\r", "jjjjjj", "/\x7f\x7f\x7f\x7fother", "\x1b", "", "q"],
    () => view(...rows), undefined, () => "17 50");
  expect(frames[2]).toContain("▎12-30 14:02:00");
  expect(frames[3]).toContain("▎12-30 14:09:00");
  expect(frames[3]).toContain("/ other▏");
  expect(frames.at(-1)).toBe(frames[2]);
});
