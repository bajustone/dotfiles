import subprocess from "node:child_process";

export function terminalSize(fd: number): [number, number] {
  // stty handles ioctl's platform-specific variadic ABI. It also reads the
  // kernel size immediately, unlike Node's SIGWINCH-updated size cache.
  const result = subprocess.spawnSync("stty", ["size"], { stdio: [fd, "pipe", "pipe"], encoding: "utf8" });
  if (result.error || result.status !== 0) throw new Error("source-first: cannot read terminal size");
  const [rows, cols] = result.stdout.trim().split(/\s+/).map(Number);
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows <= 0 || cols <= 0)
    throw new Error("source-first: cannot read terminal size");
  return [cols, rows];
}
