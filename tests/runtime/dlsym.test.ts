import { describe, test, expect } from "bun:test";
import { DlsymHelper } from "tswift/internal/runtime/dlsym-helper";

const LIBC = "/usr/lib/libSystem.B.dylib";

describe("DlsymHelper", () => {
  test("open shared library", () => {
    const dl = new DlsymHelper();
    const handle = dl.open(LIBC);
    expect(handle).not.toBe(0n);
  });

  test("resolve known symbol from libc", () => {
    const dl = new DlsymHelper();
    const handle = dl.open(LIBC);
    const addr = dl.resolve(handle, "strlen");
    expect(addr).not.toBe(0n);
  });

  test("missing symbol returns 0n", () => {
    const dl = new DlsymHelper();
    const handle = dl.open(LIBC);
    const addr = dl.resolve(handle, "__NONEXISTENT_SYMBOL_12345__");
    expect(addr).toBe(0n);
  });

  test("resolveOrThrow throws on missing", () => {
    const dl = new DlsymHelper();
    const handle = dl.open(LIBC);
    expect(() => dl.resolveOrThrow(handle, "__NONEXISTENT_SYMBOL_12345__")).toThrow();
  });

  test("open nonexistent library throws", () => {
    const dl = new DlsymHelper();
    expect(() => dl.open("/nonexistent/library.so")).toThrow();
  });

  test("handles are cached", () => {
    const dl = new DlsymHelper();
    const h1 = dl.open(LIBC);
    const h2 = dl.open(LIBC);
    expect(h1).toBe(h2);
  });
});
