import { expect, test } from "bun:test";
import { isActivity } from "./activity.ts";

const base = { at: Date.now(), project: "my-repo-012345abcdef", task: "main" };
const pi = { session: "01234567-89ab-cdef-0123-456789abcdef", entry: "abcdf012" };
const lead = { ...base, ...pi, kind: "lead", state: "working" };
const digest = "a".repeat(64);

test("the wire vocabulary excludes free text, addresses and action tickets", () => {
  expect(isActivity(lead)).toBe(true);
  for (const key of [
    "name",
    "goal",
    "label",
    "path",
    "args",
    "title",
    "output",
    "ticket",
    "source",
    "pair",
    "id",
    "__proto__",
  ])
    expect(isActivity({ ...lead, [key]: "secret" })).toBe(false);
  for (const bad of [
    { project: "/repo" },
    { project: "my-repo-012345abcdef\n" },
    { task: "\u001b[30m" },
    { task: "../main" },
    { session: "session name" },
    { entry: "entry" },
    { kind: "__proto__" },
    { state: "failed" },
    { at: Infinity },
    { at: -1 },
    { at: 2.5 },
    { at: Number.MAX_SAFE_INTEGER },
    { ref: "a".repeat(24) },
    { count: 1 },
  ])
    expect(isActivity({ ...lead, ...bad })).toBe(false);
});

test("observations distinguish missing children, recorded outcomes and saved evidence", () => {
  const fleet = { ...base, kind: "fleet" };
  expect(isActivity({ ...fleet, state: "unknown" })).toBe(true);
  expect(isActivity({ ...fleet, state: "unknown", count: 0 })).toBe(false);
  expect(isActivity({ ...fleet, state: "reported", count: 0 })).toBe(true);
  expect(isActivity({ ...fleet, state: "partial", count: 1, omitted: 2 })).toBe(false);
  expect(isActivity({ ...base, kind: "child", state: "failed", ref: "a".repeat(16) })).toBe(true);
  expect(isActivity({ ...base, kind: "child", state: "complete", ref: "worker name" })).toBe(false);
  expect(isActivity({ ...base, kind: "tool", state: "error", tool: "write", ...pi })).toBe(true);
  expect(isActivity({ ...base, kind: "tool", state: "error", tool: "bash foo", ...pi })).toBe(false);
  expect(isActivity({ ...base, kind: "review", state: "pinned", ref: "1".repeat(20) })).toBe(true);
  const check = { ...base, kind: "check", state: "passed", runner: "other", freshness: "matched" };
  expect(isActivity(check)).toBe(false);
  expect(isActivity({ ...check, digest })).toBe(true);
  expect(isActivity({ ...check, digest, freshness: "stale" })).toBe(false);
  expect(isActivity({ ...check, digest, runner: "my-project.sh" })).toBe(false);
  expect(isActivity({ ...check, freshness: "unverified" })).toBe(true);
});
