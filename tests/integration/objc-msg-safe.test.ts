// Verifies objcMsgSafe catches NSException across the FFI boundary
// instead of letting it abort the Bun process.
//
// Background: on the modern 64-bit ObjC ABI, NSException is a C++
// exception. When it propagates through Bun's zig runtime, Bun
// panics with "A C++ exception occurred" and kills the process. The
// `objc_safe.m` shim in libtrampoline.dylib wraps a single
// objc_msgSend call in an Objective-C @try/@catch so the exception
// is caught at the C boundary and converted to a result struct that
// objcMsgSafe surfaces as a thrown JS Error.

import { describe, expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { objc } from "tswift/objc";
import { objcMsgSafe, objcMsgSafeInvocation } from "tswift/internal/objc/runtime";
import type * as RuntimeTypes from "tswift/internal/objc/runtime";
import type * as BunFfiTypes from "bun:ffi";

describe("objcMsgSafe — NSException catch across FFI boundary", () => {
  test("non-throwing nullary call returns the result", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSDate");
    // [NSDate alloc] returns a non-null instance pointer; doesn't throw.
    const result = objcMsgSafe(cls, "alloc");
    expect(result).not.toBe(0n);
  });

  test("throwing nullary call (NSObject doesNotRecognize) surfaces NSException as JS Error", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSObject");
    // [NSObject nonexistentSelector] -> doesNotRecognizeSelector ->
    // [NSException raise:NSInvalidArgumentException ...]. Without the
    // safe shim this would abort the process; with the shim it
    // converts to a JS Error.
    expect(() => objcMsgSafe(cls, "nonexistentSelector")).toThrow(/ObjC NSException/);
  });

  test("Error message includes NSException name and reason", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSObject");
    try {
      objcMsgSafe(cls, "thisMethodDoesNotExist");
      expect.unreachable("should have thrown");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // NSInvalidArgumentException is the canonical name for
      // doesNotRecognizeSelector raises.
      expect(msg).toMatch(/NSInvalidArgumentException|unrecognized selector/i);
    }
  });

  test("safe call with 1 arg returns the right result", () => {
    objc.import("Foundation");
    // [NSString stringWithUTF8String:"hello"] -> NSString*
    const cls = objc.cls("NSString");
    const cstrBuf = Buffer.from("hello\0");
    const cstrPtr = BigInt(ptr(cstrBuf) as number);
    const result = objcMsgSafe(cls, "stringWithUTF8String:", [cstrPtr]);
    expect(result).not.toBe(0n);
    // -[NSString length] should be 5.
    const len = objc.msg0(result, "length");
    expect(len).toBe(5n);
  });

  test("safe call with bad arg raises NSException, gets caught", () => {
    objc.import("Foundation");
    // [NSArray arrayWithObject:nil] raises NSInvalidArgumentException
    // because nil objects are not allowed in NSArray.
    const cls = objc.cls("NSArray");
    expect(() => objcMsgSafe(cls, "arrayWithObject:", [0n])).toThrow(/NSException|invalid/i);
  });

  test("safe call with too many args throws JS-side guard", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSObject");
    expect(() => objcMsgSafe(cls, "x", [0n, 0n, 0n, 0n, 0n, 0n, 0n])).toThrow(/at most 6 args/);
  });

  // ── NSInvocation-based fully-general safe path ──
  test("invocation path: nullary call works", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSDate");
    const inst = objcMsgSafeInvocation(cls, "alloc");
    expect(inst).not.toBe(0n);
  });

  test("invocation path: catches unrecognized selector", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSObject");
    expect(() => objcMsgSafeInvocation(cls, "thisIsNotAMethod")).toThrow(/NSException/);
  });

  test("invocation path: object arg through reflection", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSString");
    const cstrBuf = Buffer.from("invocation\0");
    const cstrPtr = BigInt(ptr(cstrBuf) as number);
    // [NSString stringWithUTF8String:cstr] — char* arg via NSInvocation.
    const result = objcMsgSafeInvocation(cls, "stringWithUTF8String:", [
      { type: "*", value: cstrPtr },
    ]);
    expect(result).not.toBe(0n);
    const len = objc.msg0(result, "length");
    expect(len).toBe(10n); // "invocation"
  });

  test("invocation path: double arg through reflection (NSDate +dateWithTimeIntervalSince1970:)", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSDate");
    // +[NSDate dateWithTimeIntervalSince1970:] takes a double — exactly
    // the case the int-only objc_msg_safe_n cannot handle. NSInvocation
    // sets the arg via -setArgument:atIndex: which knows the signature.
    const result = objcMsgSafeInvocation(cls, "dateWithTimeIntervalSince1970:", [
      { type: "d", value: 1000000.0 },
    ]);
    expect(result).not.toBe(0n);
    // Verify by reading -timeIntervalSince1970 back out (ObjC double
    // returns aren't decoded by msg0; we just confirm the object was
    // created with non-null pointer).
  });

  test("invocation path: unsupported tag rejected as caught NSException", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSObject");
    expect(() => objcMsgSafeInvocation(cls, "alloc", [{ type: "?", value: 0n }])).toThrow(
      /argCount mismatch|unsupported|alloc/,
    );
  });
});

describe.if(process.platform === "darwin")("objcVarArgs argument classification", () => {
  test("a floating-point FIXED argument is refused, not placed in the wrong bank", () => {
    // A fixed argument keeps the normal method ABI, so a float belongs in
    // d0-d7. `_objc_msg_varargs_n` loads the fixed buffer with `ldr x2..x7`
    // and never writes a d register, so passing one would deliver its bit
    // pattern in an integer register while the callee read whatever was in
    // d0 — a plausible wrong number rather than a failure.
    const { objcVarArgs } = require("tswift/internal/objc/runtime") as typeof RuntimeTypes;
    const { FFIType } = require("bun:ffi") as typeof BunFfiTypes;
    objc.import("Foundation");
    const cls = objc.NSString._ptr ?? 0n;
    expect(() =>
      objcVarArgs(cls as bigint, "stringWithFormat:", [{ type: FFIType.f64, value: 1.5 }], []),
    ).toThrow(/floating-point/);
  });

  test("many mixed variadic arguments all arrive — they live on the stack by convention", () => {
    // On Apple arm64 EVERY variadic argument is passed on the stack; there is
    // no register portion to overflow from. `_objc_msg_varargs_n` copies the
    // whole packed buffer into the callee's frame, so "excess arguments spill
    // correctly" is the ordinary path rather than an edge case — but only a
    // count past any plausible register bank shows it working.
    const { objcVarArgs } = require("tswift/internal/objc/runtime") as typeof RuntimeTypes;
    const { FFIType } = require("bun:ffi") as typeof BunFfiTypes;
    objc.import("Foundation");
    const cls = objc.NSString._ptr ?? 0n;
    const fmt = objc.NSString.stringWithUTF8String_(
      "%ld-%.1f-%ld-%.1f-%ld-%.1f-%ld-%.1f-%ld-%.1f",
    ) as { _ptr: bigint };
    const out = objcVarArgs(
      cls as bigint,
      "stringWithFormat:",
      [{ type: FFIType.u64, value: fmt._ptr }],
      [
        { type: FFIType.u64, value: 1n },
        { type: FFIType.f64, value: 2.5 },
        { type: FFIType.u64, value: 3n },
        { type: FFIType.f64, value: 4.5 },
        { type: FFIType.u64, value: 5n },
        { type: FFIType.f64, value: 6.5 },
        { type: FFIType.u64, value: 7n },
        { type: FFIType.f64, value: 8.5 },
        { type: FFIType.u64, value: 9n },
        { type: FFIType.f64, value: 10.5 },
      ],
    );
    expect(out).not.toBe(0n);
    // "1-2.5-3-4.5-5-6.5-7-8.5-9-10.5" is 30 characters. A dropped or
    // misplaced argument changes the length, and the last pair is the one
    // furthest from any register bank.
    expect(objcMsgSafeInvocation(out, "length")).toBe(30n);
  });

  test("a floating-point VARIADIC argument is fine — promotion to 8 bytes is the convention", () => {
    // The variadic slots are a different case: AAPCS64 promotes a float to a
    // double in an 8-byte slot, which is exactly what the packer does.
    const { objcVarArgs } = require("tswift/internal/objc/runtime") as typeof RuntimeTypes;
    const { FFIType } = require("bun:ffi") as typeof BunFfiTypes;
    objc.import("Foundation");
    const cls = objc.NSString._ptr ?? 0n;
    const fmt = objc.NSString.stringWithUTF8String_("%.2f") as { _ptr: bigint };
    const out = objcVarArgs(
      cls as bigint,
      "stringWithFormat:",
      [{ type: FFIType.u64, value: fmt._ptr }],
      [{ type: FFIType.f64, value: 2.5 }],
    );
    expect(out).not.toBe(0n);
    // "2.50" — four characters. Reading the length rather than the bytes
    // keeps this about the ARGUMENT reaching the callee correctly: a float
    // delivered in the wrong bank formats as something else entirely, and
    // almost never as four characters.
    const len = objcMsgSafeInvocation(out, "length");
    expect(len).toBe(4n);
  });
});
