import { closeSync, constants, openSync } from "node:fs";
import { dlopen } from "bun:ffi";

// The same kernel lock as previous launchers/checkpoints. It is released on
// process exit, including a crash; never delete or recreate a busy lock file.
const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  flock: { args: ["i32", "i32"], returns: "i32" },
});
const EXCLUSIVE = 2, NONBLOCK = 4;

export function withLock<T>(path: string, fn: () => T, wait = true): T {
  const fd = openSync(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    if (libc.symbols.flock(fd, wait ? EXCLUSIVE : EXCLUSIVE | NONBLOCK) !== 0)
      throw new Error("source-first: could not acquire lock");
    return fn();
  } finally {
    closeSync(fd);
  }
}
