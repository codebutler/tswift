/** Types that Swift has from C and Objective-C, and what Swift adds to them. */
import { describe, expect, test } from "bun:test";
import { functionCatalog } from "tswift/_functions";
import {
  CGAffineTransform,
  CGImageAlphaInfo,
  CGRect,
  NSDecimal,
  NSItemProvider,
  NSRunLoop,
  NSURLSessionWebSocketTask,
} from "tswift/__C";
import * as Swift from "tswift/Swift";
import { asSwift } from "tswift";
import { StrokeStyle, Text } from "tswift/SwiftUI";
import { NSDate } from "tswift/objc/Foundation/NSDate";
import { NSRunLoop as RunLoop } from "tswift/objc/Foundation/NSRunLoop";
import { objc } from "tswift/objc";
import { swift } from "tswift/internal/swiftui/swift";

test("what a protocol gives a type of C's or a number is there", () => {
  expect(Swift.Int.max).toBe(2n ** 63n - 1n);
  const zero: number = Swift.Double.zero;
  expect(zero).toBe(0);
  expect(NSDecimal.zero.description).toBe("0");
});

// Its exponent and sign are bit-fields, which Swift says nothing of.
test("a C struct with something in it that Swift does not show is a value like any other", () => {
  const price = NSDecimal({ string: "-12.345" })!;
  expect(price.description).toBe("-12.345");
  expect(NSDecimal.zero.distance({ to: price }).description).toBe("-12.345");
  expect(price.isLess({ than: NSDecimal.zero })).toBe(true);
  expect(price.exponent).toBe(-3);
  expect(price.significand.description).toBe("12345");
});

test("what Swift adds to a struct or an enum of C's", () => {
  const rect = { origin: { x: 10, y: 20 }, size: { width: 100, height: 50 } };
  const { insetBy, union, contains, maxX } = asSwift(rect, CGRect);
  expect(insetBy({ dx: 5, dy: 10 })).toEqual({
    origin: { x: 15, y: 30 },
    size: { width: 90, height: 30 },
  });
  expect(union({ origin: { x: 0, y: 0 }, size: { width: 1, height: 1 } }).origin).toEqual({
    x: 0,
    y: 0,
  });
  expect([contains({ x: 11, y: 21 }), maxX]).toEqual([true, 110]);
  expect(asSwift({ rawValue: 1n }, CGImageAlphaInfo).debugDescription).toBe("premultipliedLast");
  expect(() => asSwift({ origin: rect.origin } as CGRect, CGRect)).toThrow("expected CGRect, not");
});

test("an Objective-C object is not of another class", () => {
  expect(() =>
    asSwift(
      objc.NSObject.alloc()
        .init(),
      NSItemProvider,
    ),
  ).toThrow("is not __C.NSItemProvider");
});

test("a type without functions, which Swift nests in one of Objective-C's, is there", () => {
  const { Message } = NSURLSessionWebSocketTask;
  expect(Swift.String({ describing: Message.string("hello") })).toBe('string("hello")');
  const main = RunLoop.mainRunLoop;
  let ran = false;
  asSwift(main, NSRunLoop).schedule({ options: null }, () => {
    ran = true;
  });
  main.runUntilDate(NSDate.dateWithTimeIntervalSinceNow(0.05));
  expect(ran).toBe(true);
});

// Swift compiles what it knows of a C type into each program that uses it, and
// none of Apple's libraries has these.
describe("a C type that no library describes", () => {
  test("a struct", () => {
    const parts = {
      scale: { width: 2, height: 3 },
      horizontalShear: 0,
      rotation: 0,
      translation: { dx: 4, dy: 5 },
    };
    expect(CGAffineTransform(parts)).toEqual({ a: 2, b: 0, c: 0, d: 3, tx: 4, ty: 5 });
  });

  test("an enum is what it holds", () => {
    const style = StrokeStyle({ lineWidth: 2, lineCap: { rawValue: 1n } });
    expect(style.lineCap).toEqual({ rawValue: 1 });
    expect(style.lineJoin).toEqual({ rawValue: 0 });
  });

  test("a string with a type of its own", () => {
    expect(Swift.String({ describing: Text("a").textContentType(null) })).toContain(
      "EnvironmentKeyWritingModifier",
    );
  });

  test("each has one metadata", () => {
    const names = Object.keys(functionCatalog.imported)
      .filter((n) => functionCatalog.imported[n] !== "protocol")
      .map((n) => n.slice("__C.".length));
    expect(
      names.filter((n) => {
        const found = swift.types.importedMetadata(n);
        return found === null || found !== swift.types.importedMetadata(n);
      }),
    ).toEqual([]);
  });
});
