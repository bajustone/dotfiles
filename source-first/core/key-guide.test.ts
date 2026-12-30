import { expect, test, spyOn } from "bun:test";
import { lines, show, SECTIONS } from "./key-guide.ts";
import { width } from "./picker.ts";

test("key guide keeps every chord and description on wide and narrow screens", () => {
  const wide = Array.from(lines(96), (line) => (typeof line === "string" ? line : line[0])).join("\n");
  const narrow = Array.from(lines(49), (line) => (typeof line === "string" ? line : line[0]));
  for (const [section, entries] of SECTIONS) {
    expect(wide).toContain(section);
    expect(narrow).toContain(section);
    for (const [key, label] of entries) {
      expect(wide).toContain(key);
      expect(wide).toContain(label);
      expect(narrow.join("\n")).toContain(key);
      for (const word of label.split(/\s+/)) expect(narrow.join("\n")).toContain(word);
    }
  }
  expect(narrow.some((line) => line.startsWith("    "))).toBe(true);
  for (const line of narrow) expect(width(line)).toBeLessThanOrEqual(49);
});
test("non-terminal guide is readable text without terminal modes or escapes", () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const stdin = process.stdin,
    descriptor = Object.getOwnPropertyDescriptor(stdin, "isTTY");
  Object.defineProperty(stdin, "isTTY", { value: false, configurable: true });
  try {
    show();
    expect(log.mock.calls[0][0]).toBe("Source First keys");
    expect(log.mock.calls[1][0]).toContain("Space gd");
    expect(log.mock.calls[1][0]).not.toContain("\x1b");
  } finally {
    log.mockRestore();
    if (descriptor) Object.defineProperty(stdin, "isTTY", descriptor);
    else Reflect.deleteProperty(stdin, "isTTY");
  }
});
