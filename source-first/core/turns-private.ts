import { dlopen, ptr } from "bun:ffi";

// The explicit checkpoint helper and its Git children share the original file-size
// cap, including temporary packs, not merely the final retained directory.
export function limitFiles(bytes: number): () => void {
  if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("unsupported platform");
  const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    getrlimit: { args: ["i32", "ptr"], returns: "i32" },
    setrlimit: { args: ["i32", "ptr"], returns: "i32" },
  });
  const original = new BigUint64Array(2);
  if (libc.symbols.getrlimit(1, ptr(original)) !== 0) {
    libc.close();
    throw new Error("getrlimit failed");
  }
  const next = new BigUint64Array(original);
  if (next[0] > BigInt(bytes)) next[0] = BigInt(bytes);
  if (libc.symbols.setrlimit(1, ptr(next)) !== 0) {
    libc.close();
    throw new Error("setrlimit failed");
  }
  return () => {
    const result = libc.symbols.setrlimit(1, ptr(original));
    libc.close();
    if (result !== 0) throw new Error("setrlimit failed");
  };
}

// Git paths are bytes. JSON's surrogate escapes preserve older Python marks,
// while names/text in the changes payload stay byte-for-byte unchanged.
export function fsdecode(bytes: Buffer): string {
  const parts: string[] = [];
  let start = 0,
    i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let n =
      b < 0x80 ? 1 : b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
    if (n && i + n <= bytes.length) {
      for (let j = 1; j < n; j++)
        if ((bytes[i + j] & 0xc0) !== 0x80) {
          n = 0;
          break;
        }
      if (
        (n === 3 && ((b === 0xe0 && bytes[i + 1] < 0xa0) || (b === 0xed && bytes[i + 1] >= 0xa0))) ||
        (n === 4 && ((b === 0xf0 && bytes[i + 1] < 0x90) || (b === 0xf4 && bytes[i + 1] >= 0x90)))
      )
        n = 0;
    } else n = 0;
    if (n) {
      i += n;
      continue;
    }
    parts.push(bytes.subarray(start, i).toString(), String.fromCharCode(0xdc00 + b));
    start = ++i;
  }
  parts.push(bytes.subarray(start).toString());
  return parts.join("");
}
