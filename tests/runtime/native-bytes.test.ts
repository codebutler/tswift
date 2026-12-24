/**
 * Zero-sized Swift types (EmptyView, Never, EmptyModifier, EmptyMapContent,
 * any struct with no stored properties) report `size == 0` from their value
 * witness table. `bun:ffi`'s `toArrayBuffer` rejects a zero length, so the
 * runtime must not hand a VWT-derived size to it unguarded.
 */
import { EmptyView } from "tswift/SwiftUI";
import { toSwiftValue } from "tswift/internal/value";
import { describe, expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { nativeBytes, nativeWords } from "tswift/internal/runtime/native-bytes";

const backing = new Uint8Array(32);
backing.set([1, 2, 3, 4, 5, 6, 7, 8]);
const address = BigInt(ptr(backing) as unknown as number);

describe("nativeBytes", () => {
  test("a zero-sized value yields an empty view, not a throw", () => {
    const view = nativeBytes(address, 0);
    expect(view.byteLength).toBe(0);
  });

  test("writing a zero-length value through the empty view is a no-op", () => {
    expect(() => nativeBytes(address, 0).set(new Uint8Array(0))).not.toThrow();
    expect(backing[0]).toBe(1);
  });

  test("a non-zero size aliases the underlying native memory", () => {
    const view = nativeBytes(address, 8);
    expect(Array.from(view)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    view[0] = 99;
    expect(backing[0]).toBe(99);
    view[0] = 1;
  });

  test("a negative or fractional size is rejected", () => {
    expect(() => nativeBytes(address, -1)).toThrow(RangeError);
    expect(() => nativeBytes(address, 1.5)).toThrow(RangeError);
  });
});

describe("nativeWords", () => {
  test("zero words yields an empty view", () => {
    expect(nativeWords(address, 0).length).toBe(0);
  });

  test("one word reads the first eight native bytes little-endian", () => {
    expect(nativeWords(address, 1)[0]).toBe(0x0807060504030201n);
  });
});

test("a zero-sized Swift value reaches the runtime", () => {
  expect(toSwiftValue(EmptyView()).size).toBe(0);
});
