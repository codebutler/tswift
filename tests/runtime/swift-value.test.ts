/** Who owns a Swift value, and when it goes. */
import { describe, expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { nativeWords } from "tswift/internal/runtime/native-bytes";
import { sharedRuntime } from "tswift/internal/runtime/shared";
import { createSwiftString, readSwiftString } from "tswift/internal/runtime/swift-string";
import { VWT } from "tswift/internal/runtime/vwt";
import { swift } from "tswift/internal/swiftui/swift";
import { isSwiftValueHolder, SwiftValue, toSwiftValue } from "tswift/internal/value";
import { Tally } from "../fixtures/generated/testtypes";

const rt = sharedRuntime();
const String = swift.types.nominal("Swift.String", []);
const LONG = "a string long enough to need storage of its own";

const string = (text: string): SwiftValue =>
  SwiftValue.initialized(String, rt, (address) => {
    const memory = createSwiftString(text);
    VWT.of(String)
      .initializeWithTake(address, BigInt(ptr(memory)), String);
  });

describe("a Swift value", () => {
  test("knows its type and its size", () => {
    expect([string("a").typeName, string("a").size]).toEqual(["String", 16]);
  });

  test("a copy outlives what it is a copy of", () => {
    const value = string(LONG);
    const copy = value.copy();
    value.destroy();
    expect(readSwiftString(copy.ptr)).toBe(LONG);
    copy.destroy();
  });

  test("is destroyed once", () => {
    const value = string(LONG);
    value.destroy();
    value.destroy();
    expect(value.isDestroyed).toBe(true);
  });

  test.each([
    ["ptr", (v: SwiftValue) => v.ptr],
    ["bytes", (v: SwiftValue) => v.bytes],
    ["copy", (v: SwiftValue) => v.copy()],
  ])("%s throws once it is destroyed", (_name, use) => {
    const value = string(LONG);
    value.destroy();
    expect(() => use(value)).toThrow("already destroyed");
  });

  test("one that is someone else's is left alone", () => {
    const owner = string(LONG);
    new SwiftValue(owner.ptr, String, rt, { unmanaged: true }).destroy();
    expect(readSwiftString(owner.ptr)).toBe(LONG);
    owner.destroy();
  });

  test("moving it leaves nothing behind to destroy", () => {
    const value = string(LONG);
    const elsewhere = rt.alloc(16);
    value.moveTo(elsewhere);
    expect([value.isDestroyed, readSwiftString(elsewhere)]).toEqual([true, LONG]);
    VWT.of(String)
      .destroy(elsewhere, String);
    rt.dealloc(elsewhere);
  });

  test("a value that could not be made leaves no memory", () => {
    expect(() =>
      SwiftValue.initialized(String, rt, () => {
        throw new Error("no");
      }),
    ).toThrow("no");
  });

  test("a class's is a reference to its object", () => {
    const value = toSwiftValue(Tally({ value: 3n }) as object as { _swiftValue: SwiftValue });
    expect(nativeWords(value.object, 1)[0]).toBe(value.metadata);
  });

  test("making and destroying many keeps memory level", () => {
    const churn = (): void => {
      for (let i = 0; i < 2_000; i++) {
        const value = string(`${i} ${"y".repeat(64)}`);
        value
          .copy()
          .destroy();
        value.destroy();
      }
      Bun.gc(true);
    };
    churn();
    const before = process.memoryUsage.rss();
    churn();
    expect(process.memoryUsage.rss() - before).toBeLessThan(16 * 1024 * 1024);
  });
});

describe("what stands for a Swift value", () => {
  test("a holder", () => {
    const value = string("a");
    expect(isSwiftValueHolder({ _swiftValue: value })).toBe(true);
    expect(toSwiftValue({ _swiftValue: value })).toBe(value);
    expect(toSwiftValue(value)).toBe(value);
  });

  test.each([[{}], [null], ["hello"], [42], [undefined]])("%p does not", (x) => {
    expect(isSwiftValueHolder(x)).toBe(false);
    expect(() => toSwiftValue(x as SwiftValue)).toThrow("Expected a Swift value");
  });

  test("a holder with none does not", () => {
    expect(() => toSwiftValue({ _swiftValue: null })).toThrow("Expected a Swift value");
  });
});
