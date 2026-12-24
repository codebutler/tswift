/** Strings in both directions, in each form Swift has for one. */
import { describe, expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { sharedRuntime } from "tswift/internal/runtime/shared";
import { createSwiftArray } from "tswift/internal/runtime/swift-array";
import { createSwiftString, readSwiftString } from "tswift/internal/runtime/swift-string";
import { VWT } from "tswift/internal/runtime/vwt";
import { swift } from "tswift/internal/swiftui/swift";

const rt = sharedRuntime();
const String = swift.types.nominal("Swift.String", []);
const destroy = (memory: Uint8Array, type = String): void =>
  VWT.of(type)
    .destroy(BigInt(ptr(memory)), type);

describe("a string", () => {
  test.each([
    ["none", ""],
    ["small ASCII", "hi"],
    ["15 bytes, the most Swift keeps in place", "123456789012345"],
    ["16 bytes", "1234567890123456"],
    ["small, not ASCII", "Edit me\u{1f914}"],
    ["15 bytes, not ASCII", "0123456789abc\u00e9"],
    ["16 bytes in 15 characters", "0123456789abcd\u00e9"],
    ["combining marks and joined emoji", "ȩ́ å 👩‍👩‍👧‍👦 🇯🇵"],
    ["with zeros in it", "a\0b\0c and enough more to need storage"],
    ["starting with a byte order mark", "\uFEFFtext"],
    ["very long", "0123456789".repeat(10_000)],
  ])("%s", (_name, text) => {
    const memory = createSwiftString(text);
    expect(readSwiftString(BigInt(ptr(memory)))).toBe(text);
    destroy(memory);
  });

  test("half a surrogate pair becomes a replacement character", () => {
    const memory = createSwiftString("a\ud83d");
    expect(readSwiftString(BigInt(ptr(memory)))).toBe("a\ufffd");
    destroy(memory);
  });
});

describe("an array", () => {
  test("has the elements it was given, and owns them", () => {
    const texts = ["a", "a string long enough to need storage of its own", "c"];
    const { stride } = VWT.of(String);
    const together = rt.alloc(texts.length * stride);
    texts.forEach((text, i) => {
      VWT.of(String)
        .initializeWithTake(
          together + BigInt(i * stride),
          BigInt(ptr(createSwiftString(text))),
          String,
        );
    });
    const memory = createSwiftArray(String, together, texts.length);
    rt.dealloc(together);
    const type = swift.types.nominal("Swift.Array", [String]);
    const value = swift.toJS(BigInt(ptr(memory)), type) as {
      count: number;
      joined(options: { separator: string }): string;
    };
    destroy(memory, type);
    Bun.gc(true);
    expect(value.count).toBe(3);
    expect(value.joined({ separator: "|" })).toBe(texts.join("|"));
  });

  test("of nothing", () => {
    const memory = createSwiftArray(String, 0n, 0);
    const type = swift.types.nominal("Swift.Array", [String]);
    expect((swift.toJS(BigInt(ptr(memory)), type) as { isEmpty: boolean }).isEmpty).toBe(true);
    destroy(memory, type);
  });
});
