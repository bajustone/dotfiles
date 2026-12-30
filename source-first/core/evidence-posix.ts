import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { dlopen, toArrayBuffer, type Pointer } from "bun:ffi";

// All traversal is descriptor-relative. Never replace this with path-based
// lstat/open pairs: a renamed ancestor could otherwise redirect the read.
const darwin = process.platform === "darwin";
if ((!darwin && process.platform !== "linux") || !["arm64", "x64"].includes(process.arch))
  throw new Error("checkout evidence unavailable");
const statName = darwin && process.arch === "x64" ? "fstatat$INODE64" : "fstatat";
const dirName = darwin && process.arch === "x64" ? "readdir$INODE64" : "readdir";
const errnoName = darwin ? "__error" : "__errno_location";
const libc = (() => {
  try {
    return dlopen(darwin ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
      openat: { args: ["i32", "ptr", "i32"], returns: "i32" },
      dup: { args: ["i32"], returns: "i32" },
      fchdir: { args: ["i32"], returns: "i32" },
      [statName]: { args: ["i32", "ptr", "ptr", "i32"], returns: "i32" },
      readlinkat: { args: ["i32", "ptr", "ptr", "u64"], returns: "i64" },
      fdopendir: { args: ["i32"], returns: "ptr" },
      [dirName]: { args: ["ptr"], returns: "ptr" },
      closedir: { args: ["ptr"], returns: "i32" },
      [errnoName]: { args: [], returns: "ptr" },
    });
  } catch {
    throw new Error("checkout evidence unavailable");
  }
})();
const native = libc.symbols;
const errnoPointer = native[errnoName]() as Pointer;
const errno = new Int32Array(toArrayBuffer(errnoPointer, 0, 4));
const nofollow = darwin ? 0x20 : 0x100; // AT_SYMLINK_NOFOLLOW
const cloexec = darwin ? 0x1000000 : 0x80000; // O_CLOEXEC
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | cloexec;
const fail = (): never => {
  throw new Error("checkout evidence unavailable");
};
function cstring(name: Buffer): Buffer {
  if (name.includes(0)) fail();
  return Buffer.concat([name, Buffer.from([0])]);
}

export interface Signature {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}
export function same(a: Signature, b: Signature): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}
export function kind(info: Signature): number {
  return Number(info.mode) & 0o170000;
}
export const REGULAR = 0o100000,
  DIRECTORY = 0o040000,
  SYMLINK = 0o120000;

export function statAt(fd: number, name: Buffer): Signature | null {
  // Native struct stat layouts for the supported 64-bit POSIX ABIs only.
  // Oversize storage is intentional; none of its padding enters the digest.
  const bytes = Buffer.alloc(256);
  if (native[statName](fd, cstring(name), bytes, nofollow) !== 0) {
    if (errno[0] === 2) return null; // ENOENT, not ENOTDIR or ELOOP
    return fail();
  }
  const time = (offset: number) =>
    bytes.readBigInt64LE(offset) * 1_000_000_000n + bytes.readBigInt64LE(offset + 8);
  const modeOffset = process.arch === "x64" ? 24 : 16;
  return darwin
    ? {
        dev: BigInt(bytes.readUInt32LE(0)),
        ino: bytes.readBigUInt64LE(8),
        mode: BigInt(bytes.readUInt16LE(4)),
        size: bytes.readBigInt64LE(96),
        mtimeNs: time(48),
        ctimeNs: time(64),
      }
    : {
        dev: bytes.readBigUInt64LE(0),
        ino: bytes.readBigUInt64LE(8),
        mode: BigInt(bytes.readUInt32LE(modeOffset)),
        size: bytes.readBigInt64LE(48),
        mtimeNs: time(88),
        ctimeNs: time(104),
      };
}

export function directory(root: number, parts: Buffer[]): number | null {
  let current = native.dup(root);
  if (current < 0) fail();
  try {
    for (const part of parts) {
      const child = native.openat(current, cstring(part), directoryFlags);
      if (child < 0) {
        if (errno[0] === 2) {
          closeSync(current);
          return null;
        }
        fail();
      }
      closeSync(current);
      current = child;
    }
    return current;
  } catch (error) {
    closeSync(current);
    throw error;
  }
}

export function openRoot(root: Buffer): number {
  if (root[0] !== 47) return fail();
  const slash = openSync("/", directoryFlags);
  if (root.length === 1) return slash;
  try {
    const fd = directory(slash, splitPath(root).slice(1));
    if (fd === null) return fail();
    return fd;
  } finally {
    closeSync(slash);
  }
}

export function enterRoot(root: Buffer): void {
  const fd = openRoot(root);
  try {
    if (native.fchdir(fd) !== 0) fail();
  } finally {
    closeSync(fd);
  }
}

export function splitPath(path: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === 47) {
      parts.push(path.subarray(start, i));
      start = i + 1;
    }
  }
  parts.push(path.subarray(start));
  return parts;
}

export function children(fd: number): Buffer[] {
  const copy = native.dup(fd);
  if (copy < 0) return fail();
  const stream = native.fdopendir(copy);
  if (!stream) {
    closeSync(copy);
    return fail();
  }
  try {
    const names: Buffer[] = [];
    for (;;) {
      errno[0] = 0;
      const entry = native[dirName](stream);
      if (!entry) {
        if (errno[0] !== 0) fail();
        return names;
      }
      const header = Buffer.from(toArrayBuffer(entry as Pointer, 0, darwin ? 21 : 19));
      const length = header.readUInt16LE(16);
      const start = darwin ? 21 : 19;
      if (length <= start) fail();
      const bytes = Buffer.from(toArrayBuffer(entry as Pointer, start, length - start));
      const end = bytes.indexOf(0);
      if (end < 1 || (darwin && end !== header.readUInt16LE(18))) fail();
      const name = Buffer.from(bytes.subarray(0, end));
      if (name.equals(Buffer.from(".")) || name.equals(Buffer.from(".."))) continue;
      if (name.includes(47)) fail();
      names.push(name);
    }
  } finally {
    if (native.closedir(stream) !== 0) fail();
  }
}

export function linkAt(fd: number, name: Buffer, size: bigint): Buffer {
  // POSIX symlinks are small; reject unexpected sizes rather than allocate
  // unbounded memory or silently hash a truncated target.
  if (size < 0n || size > 1024n * 1024n) return fail();
  const target = Buffer.alloc(Number(size) + 1);
  const count = Number(native.readlinkat(fd, cstring(name), target, target.length));
  if (count < 0 || count !== Number(size)) return fail();
  return target.subarray(0, count);
}

// Sequential short-lived helper: reuse one read buffer across the checkout.
// The callback consumes each slice synchronously, before the next read.
const block = Buffer.allocUnsafe(1024 * 1024);
export function readAt(parent: number, name: Buffer, before: Signature, chunk: (bytes: Buffer) => void): void {
  const fd = native.openat(
    parent,
    cstring(name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | cloexec,
  );
  if (fd < 0) return fail();
  try {
    if (!same(before, fstatSync(fd, { bigint: true }))) fail();
    let read = 0n;
    for (;;) {
      const count = readSync(fd, block, 0, block.length, null);
      if (!count) break;
      read += BigInt(count);
      if (read > before.size) fail();
      chunk(block.subarray(0, count));
    }
    if (read !== before.size || !same(before, fstatSync(fd, { bigint: true }))) fail();
  } finally {
    closeSync(fd);
  }
}
