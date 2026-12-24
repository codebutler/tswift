/**
 * The running macOS version.
 *
 * The SDK the bindings were generated from can be newer than the system, so
 * "declared in the SDK" does not mean "present here".
 */
import { dlopen, FFIType, ptr } from "bun:ffi";

let _version: string | null = null;

/** Product version, e.g. `"27.0"` — `sysctl kern.osproductversion`. */
export function macOSVersion(): string {
  if (_version !== null) return _version;
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    sysctlbyname: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u64],
      returns: FFIType.i32,
    },
  });
  const out = new Uint8Array(64);
  const size = new BigUint64Array([BigInt(out.length)]);
  const name = Buffer.from("kern.osproductversion\0");
  if (symbols.sysctlbyname(ptr(name), ptr(out), ptr(size), 0n, 0n) !== 0) {
    throw new Error("sysctl kern.osproductversion failed");
  }
  _version = new TextDecoder().decode(out.subarray(0, Number(size[0]) - 1));
  return _version;
}

/** Compare dotted versions numerically: `27.10` is later than `27.2`. */
export function compareVersions(a: string, b: string): number {
  const x = a
    .split(".")
    .map(Number);
  const y = b
    .split(".")
    .map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
