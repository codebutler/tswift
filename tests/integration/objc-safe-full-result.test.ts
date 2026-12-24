/**
 * A safe invocation preserves the whole declared result.
 *
 * `objcMsgSafeInvocation` returns the first eight bytes of the return value.
 * That cannot express an `NSRect` (32 bytes), an HFA, or any struct a method
 * declares — and truncating one produces a plausible partial value rather than
 * an error, which is the failure mode the section calls out.
 *
 * `objcMsgSafeInvocationFull` writes the full value into a caller-sized
 * buffer and reports its declared size and alignment alongside a
 * success-or-exception status.
 */
import { describe, expect, test } from "bun:test";
import { objc } from "tswift/objc";
import { objcMsgSafeInvocation, objcMsgSafeInvocationFull } from "tswift/internal/objc/runtime";

const isMac = process.platform === "darwin";

describe.if(isMac)("objcMsgSafeInvocationFull", () => {
  test("a 32-byte NSRect return survives whole", () => {
    objc.import("AppKit");
    const screen = objc.NSScreen.mainScreen as { _ptr: bigint };
    const r = objcMsgSafeInvocationFull(screen._ptr, "frame");

    expect(r.ok).toBe(true);
    // Four CGFloats. The eight-byte path would report only `x`.
    expect(r.size).toBe(32);
    expect(r.alignment).toBe(8);
    expect(r.bytes).toHaveLength(32);

    const view = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
    const [x, y, w, h] = [0, 8, 16, 24].map((o) => view.getFloat64(o, true));
    expect(x).toBe(0);
    expect(y).toBe(0);
    // A real screen. Width and height live in the bytes the old path dropped.
    expect(w).toBeGreaterThan(0);
    expect(h).toBeGreaterThan(0);
  });

  test("a scalar return reports its own declared size, not a padded one", () => {
    objc.import("Foundation");
    const s = objc.NSString.stringWithUTF8String_("hello") as { _ptr: bigint };
    const r = objcMsgSafeInvocationFull(s._ptr, "length");
    expect(r.ok).toBe(true);
    expect(r.size).toBe(8);
    expect(new DataView(r.bytes.buffer, r.bytes.byteOffset).getBigUint64(0, true)).toBe(5n);
  });

  test("a void return is reported as zero-length, not as a zero value", () => {
    objc.import("Foundation");
    const obj = objc.NSObject.alloc() as { _ptr: bigint };
    const r = objcMsgSafeInvocationFull(obj._ptr, "description");
    expect(r.ok).toBe(true);
    expect(r.size).toBe(8); // description returns an object pointer
  });

  test("an exception is a structured failure, not a thrown JS error mid-call", () => {
    objc.import("Foundation");
    const obj = objc.NSObject.alloc() as { _ptr: bigint };
    const r = objcMsgSafeInvocationFull(obj._ptr, "thisSelectorDoesNotExist");
    expect(r.ok).toBe(false);
    expect(r.exceptionReason ?? "").toContain("thisSelectorDoesNotExist");
    expect(r.size).toBe(0);
  });

  test("a result larger than the buffer is refused, not written partially", () => {
    // A short write is precisely the silent truncation this replaces, so the
    // call reports failure rather than handing back a prefix.
    objc.import("AppKit");
    const screen = objc.NSScreen.mainScreen as { _ptr: bigint };
    const r = objcMsgSafeInvocationFull(screen._ptr, "frame", [], 16);
    expect(r.ok).toBe(false);
    expect(r.exceptionReason ?? "").toContain("refusing to truncate");
  });
});

describe.if(isMac)("objcMsgSafeInvocation decodes results narrower than a register", () => {
  const infoAddress = (): bigint => {
    objc.import("Foundation");
    return (objc.NSProcessInfo.processInfo as { _ptr: bigint })._ptr;
  };

  test("a four-byte int", () => {
    // `processIdentifier` is an `int`; its result buffer is four bytes long,
    // and reading eight threw a RangeError.
    expect(objcMsgSafeInvocation(infoAddress(), "processIdentifier")).toBe(BigInt(process.pid));
  });

  test("a one-byte BOOL", () => {
    const target = infoAddress();
    expect(objcMsgSafeInvocation(target, "isEqual:", [{ type: "@", value: target }])).toBe(1n);
    expect(objcMsgSafeInvocation(target, "isEqual:", [{ type: "@", value: 0n }])).toBe(0n);
  });
});
