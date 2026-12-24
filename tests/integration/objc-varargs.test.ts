// Verifies the objcVarArgs helper actually round-trips through
// `+[NSString stringWithFormat:]` — the canonical ObjC varargs selector.
//
// Background: `method_getTypeEncoding` truncates at the last fixed arg per
// Apple's ObjC ABI, so the codegen cannot auto-emit a wrapper for varargs
// selectors. `objcVarArgs` is for those.

import { describe, expect, test } from "bun:test";
import { FFIType } from "bun:ffi";
import { objc } from "tswift/objc";
import { objcVarArgs } from "tswift/internal/objc/runtime";

describe("objcVarArgs — ObjC variadic dispatch", () => {
  test("zero-substitution baseline (fmt only, no varargs) returns a usable NSString", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSString");
    const fmt = objc.nsString("plain");

    const result = objcVarArgs(cls, "stringWithFormat:", [{ type: FFIType.u64, value: fmt }], []);

    expect(result).not.toBe(0n);
    const len = objc.msg0(result, "length");
    expect(len).toBe(5n);
  });

  // Verifies the `_objc_msg_varargs_n` ASM trampoline correctly places
  // variadic args on the stack per AAPCS64-Darwin (the original
  // CFunction-only path SIGSEGV'd; see objc_call_arm64.s).
  test("with substitutions — varargs land on stack via ASM thunk", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSString");
    const fmt = objc.nsString("Hello %@ - %d items");
    const subject = objc.nsString("world");

    const result = objcVarArgs(
      cls,
      "stringWithFormat:",
      [{ type: FFIType.u64, value: fmt }],
      [
        { type: FFIType.u64, value: subject },
        { type: FFIType.i32, value: 42 },
      ],
    );

    expect(result).not.toBe(0n);
    const len = objc.msg0(result, "length");
    expect(len).toBe(22n);
  });

  // Two-fixed-arg variant: -[NSString stringWithFormat:locale:]
  // wait — that's not variadic. The canonical 2-fixed-arg variadic is
  // +[NSString stringWithFormat:locale:] which has no `...`. The actual
  // 2-fixed-arg variadic in the SDK is +localizedStringWithFormat:
  // (1 fixed + variadic, same shape as the basic one). The classic
  // 2-fixed example is +[NSException raise:format:...] but it
  // unwinds the process. So we exercise the _2 path against
  // +[NSString stringWithFormat:locale:] — locale=nil + format string +
  // variadic — even though it's not declared `...`-variadic, the ABI
  // still matches if we pass varargs on the stack.
  test("2-fixed-arg path via _objc_msg_varargs_2 (NSString stringWithFormat:locale:)", () => {
    objc.import("Foundation");
    const cls = objc.cls("NSString");
    const fmt = objc.nsString("v2 %@ %d");
    const subject = objc.nsString("ok");

    const result = objcVarArgs(
      cls,
      "stringWithFormat:locale:",
      [
        { type: FFIType.u64, value: fmt },
        { type: FFIType.u64, value: 0n }, // locale = nil
      ],
      [
        { type: FFIType.u64, value: subject },
        { type: FFIType.i32, value: 7 },
      ],
    );

    expect(result).not.toBe(0n);
    const len = objc.msg0(result, "length");
    // "v2 ok 7" → 7 UTF-16 code units
    expect(len).toBe(7n);
  });
});
