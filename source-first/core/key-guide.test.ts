import { expect, test, spyOn } from "bun:test";
import { frame, lines, show, SECTIONS } from "./key-guide.ts";
import { width } from "./picker.ts";

test("key guide keeps every chord and description on wide and narrow screens", () => {
  const plain = (cols: number) => Array.from(lines(cols), (line) => line.map(([label]) => label).join(""));
  const wide = plain(96).join("\n");
  const narrow = plain(49);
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
test("framed guide keeps the title, close hint and read-only footer in the viewport", () => {
  const strip = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");
  const wide = frame(100, 38, 0).screen;
  expect(wide).toContain("\x1b[1;38;2;17;17;27;48;2;203;166;247m Source First keys ");
  expect(strip(wide).split("\r\n")[1]).toContain("from Space ? in Neovim and Pi Normal");
  expect(strip(wide)).toContain("Read only. Your place and your draft stay as they are.");
  const narrow = frame(50, 16, 0);
  expect(strip(narrow.screen)).toContain("Esc close");
  expect(strip(narrow.screen)).toContain("j k scroll");
  expect(frame(50, 16, 10).at).toBe(10);
  for (const [cols, rows] of [[100, 38], [50, 16], [28, 8], [9, 3], [1, 1]]) {
    const screen = strip(frame(cols, rows, 0).screen).split("\r\n");
    expect(screen.length).toBe(rows);
    for (const row of screen) expect(width(row)).toBeLessThanOrEqual(Math.max(1, cols - 1));
  }
});
test("non-terminal guide is readable text without terminal modes or escapes", () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const stdin = process.stdin,
    descriptor = Object.getOwnPropertyDescriptor(stdin, "isTTY");
  Object.defineProperty(stdin, "isTTY", { value: false, configurable: true });
  try {
    show();
    expect(log.mock.calls[0][0]).toBe("Source First keys");
    expect(log.mock.calls[1][0]).toContain("from Space ? in Neovim and Pi Normal");
    expect(log.mock.calls[2][0]).toContain("Space gd");
    expect(log.mock.calls[2][0]).not.toContain("\x1b");
  } finally {
    log.mockRestore();
    if (descriptor) Object.defineProperty(stdin, "isTTY", descriptor);
    else Reflect.deleteProperty(stdin, "isTTY");
  }
});
