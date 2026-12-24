/**
 * Passing `nil` for an Objective-C object parameter is ordinary, pervasive
 * API usage (`-orderFront:`, `-makeKeyAndOrderFront:`, `-removeObserver:`,
 * every `sender:` argument). `callMethod` converted such arguments by
 * falling through to a bare `ffiArgs.push(arg)`, handing JavaScript `null`
 * to a `bun:ffi` `u64` parameter.
 *
 * Bun 1.3 silently coerced that to 0; Bun 1.4 rejects it with
 * "cannot convert argument to 'u64'", which took out every test that mounts
 * a window. nil must be lowered to the null pointer explicitly rather than
 * relying on host coercion.
 */
import { describe, expect, test } from "bun:test";
import { objc } from "tswift/objc";

/** The dynamic ObjC proxy types every selector as `DynamicMethod`; name the
 * two selectors under test so the assertions keep their real types. */
interface NSMutableArrayNilProbe {
  containsObject_(object: unknown): boolean;
  indexOfObject_(object: unknown): bigint;
}

function probeArray(): NSMutableArrayNilProbe {
  return objc.NSMutableArray.array() as unknown as NSMutableArrayNilProbe;
}

describe("nil object arguments", () => {
  test("null is lowered to the null pointer for an object parameter", () => {
    expect(probeArray().containsObject_(null)).toBe(false);
  });

  test("undefined is lowered to the null pointer for an object parameter", () => {
    expect(probeArray().containsObject_(undefined)).toBe(false);
  });

  test("nil object argument round-trips through a returning method", () => {
    // -indexOfObject: returns NSNotFound (== NSIntegerMax) when absent.
    expect(probeArray().indexOfObject_(null)).toBe(0x7fffffffffffffffn);
  });
});
