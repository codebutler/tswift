/** Members of Apple's classes that a subclass could override, which only a
 *  symbol that looks them up in the object leads to. */
import { describe, expect, test } from "bun:test";
import {
  type Data,
  Date,
  JSONDecoder,
  JSONEncoder,
  PropertyListDecoder,
  PropertyListEncoder,
} from "tswift/Foundation";
import { Array as SwiftArray, Dictionary, Int, String as Str } from "tswift/Swift";
import { NSHostingController, NSHostingView, Text } from "tswift/SwiftUI";
import { specialized } from "tswift/internal/swiftui/swift";

const text = (data: ReturnType<typeof Data>): string =>
  Buffer.from(data.base64EncodedString(), "base64")
    .toString();

const values = <T>(array: SwiftArray<T>): T[] => {
  const all: T[] = [];
  array.forEach((v) => {
    all.push(v);
  });
  return all;
};

describe("coders", () => {
  test("encode and decode JSON, as their properties say", () => {
    const encoder = JSONEncoder();
    encoder.outputFormatting = [JSONEncoder.OutputFormatting.prettyPrinted];
    expect(text(encoder.encode([1n, 2n]))).toBe("[\n  1,\n  2\n]");
    encoder.outputFormatting = [];
    encoder.dateEncodingStrategy = JSONEncoder.DateEncodingStrategy.secondsSince1970;
    expect(text(encoder.encode([Date({ timeIntervalSince1970: 60 })]))).toBe("[60]");
    const found = JSONDecoder().decode(specialized(SwiftArray, Int), {
      from: encoder.encode([1n, 2n, 3n]),
    });
    expect(values(found)).toEqual([1, 2, 3]);
  });

  test("and property lists", () => {
    const data = PropertyListEncoder().encode(["a", "b"]);
    expect(
      values(PropertyListDecoder().decode(specialized(SwiftArray, Str), { from: data })),
    ).toEqual(["a", "b"]);
  });

  test("throw what Swift throws", () => {
    expect(() =>
      JSONDecoder().decode(specialized(Dictionary, Str, Int), { from: JSONEncoder().encode([1n]) }),
    ).toThrow("isn’t in the correct format");
  });
});

test("a hosting view's content can be replaced", () => {
  const view = NSHostingView({ rootView: Text("a") });
  view.rootView = Text("a much longer text");
  const controller = NSHostingController({ rootView: Text("a") });
  const before = controller.sizeThatFits({ in: { width: 1000, height: 1000 } }).width;
  controller.rootView = Text("a much longer text");
  expect(controller.sizeThatFits({ in: { width: 1000, height: 1000 } }).width).toBeGreaterThan(
    before * 2,
  );
});
