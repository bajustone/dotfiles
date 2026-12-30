import { closeSync, constants, openSync } from "node:fs";
import { dlopen } from "bun:ffi";

// The same kernel lock as previous launchers/checkpoints. It is released on
// process exit, including a crash; never delete or recreate a busy lock file.
const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  flock: { args: ["i32", "i32"], returns: "i32" },
});
const EXCLUSIVE = 2,
  NONBLOCK = 4;

function acquire(path: string, wait: boolean): number {
  const fd = openSync(
    path,
    constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  if (libc.symbols.flock(fd, wait ? EXCLUSIVE : EXCLUSIVE | NONBLOCK) !== 0) {
    closeSync(fd);
    throw new Error("source-first: could not acquire lock");
  }
  return fd;
}

export function withLock<T>(path: string, fn: () => T, wait = true): T {
  const fd = acquire(path, wait);
  try {
    return fn();
  } finally {
    closeSync(fd);
  }
}

export async function withLockAsync<T>(path: string, fn: () => Promise<T>, wait = true): Promise<T> {
  const fd = acquire(path, wait);
  try {
    return await fn();
  } finally {
    closeSync(fd);
  }
}
