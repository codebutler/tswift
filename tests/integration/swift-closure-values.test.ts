/** Closures are given what their types say: each value is used as its type, and
 *  `tsc` checks that it can be. `tests/types/closures.ts` has the types alone. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { describe, expect, test } from "bun:test";
import { Future, Just } from "tswift/Combine";
import * as Swift from "tswift/Swift";
import { MeasurementFormatUnitUsage } from "tswift/Foundation";
import { NSColor } from "tswift/objc/AppKit/NSColor";
import { CGColorRef, CGContextRef, NSItemProvider } from "tswift/__C";
import { asSwift, specialized } from "tswift";
import { Color, ImageRenderer, Path, Text } from "tswift/SwiftUI";
import { objc } from "tswift/objc";
import { mounted } from "../helpers/mounted";

describe("what a closure is given", () => {
  test("the elements of an array, also after another call", () => {
    const seen: string[] = [];
    Swift.Array(["b", "a"])
      .sorted()
      .forEach((s) => {
        seen.push(s.toUpperCase());
      });
    expect(seen).toEqual(["A", "B"]);
  });

  test("a bigint, which Swift has as Int, as a number where it fits", () => {
    const seen: (number | bigint)[] = [];
    Swift.Array([1n, 2n ** 60n])
      .forEach((n) => {
        seen.push(n);
      });
    expect(seen).toEqual([1, 2n ** 60n]);
  });

  test("Swift values as objects of their type", () => {
    const seen: string[] = [];
    Swift.Array([Color.red, Color.blue])
      .forEach((c) => {
        seen.push(c.description);
      });
    expect(seen).toEqual(["red", "blue"]);
  });

  test("more than the literals a sequence was made of", () => {
    const seen: string[] = [];
    Swift.stride({ from: 0, to: 3, by: 1 })
      .forEach((n) => {
        seen.push(n.toFixed(1));
      });
    expect(seen).toEqual(["0.0", "1.0", "2.0"]);
  });

  test("what a publisher gives", () => {
    const seen: string[] = [];
    const subscription = Just("a").sink({
      receiveValue: (v) => {
        seen.push(v.toUpperCase());
      },
    });
    expect(seen).toEqual(["A"]);
    subscription.cancel();
  });

  test("the phase of an animation, an element of what was passed", () => {
    const seen = new Set<string>();
    const window = mounted(
      Text("a").phaseAnimator([1, 2], (view, phase) => {
        seen.add(phase.toFixed(1));
        return view.opacity(phase / 2);
      }),
    );
    expect(seen.has("1.0")).toBe(true);
    window.close();
  });
});

test("an object of CoreFoundation's has its address, and goes back into Swift", () => {
  const color = Color({ red: 1, green: 0, blue: 0 }).cgColor!;
  expect(typeof color._ptr).toBe("bigint");
  expect(asSwift(color, CGColorRef)._ptr).toBe(color._ptr);
  expect(NSColor.colorWithCGColor(color._ptr)!.redComponent).toBe(1);
  expect(Color({ cgColor: color }).cgColor!._ptr).toBe(color._ptr);
  const path = Path({ origin: { x: 0, y: 0 }, size: { width: 3, height: 4 } }).cgPath;
  expect(Path(path).boundingRect).toEqual({
    origin: { x: 0, y: 0 },
    size: { width: 3, height: 4 },
  });
});

test("a closure of Apple's that a closure is given can be called: `Future`", () => {
  const got: unknown[] = [];
  const IntFuture = specialized(Future, Swift.Int, Swift.Never);
  const running = IntFuture((promise) => {
    promise(specialized(Swift.Result, Swift.Int, Swift.Never).success(5n));
  }).sink({
    receiveValue: (v) => {
      got.push(v);
    },
  });
  expect(got).toEqual([5]);
  running.cancel();
  expect(() => Swift.Result.success(5n)).toThrow(
    "Swift.Result is generic: say what it is of, as in specialized(Result, …).success",
  );
});

test("a closure of Apple's that a closure is given can be called: `NSItemProvider.registerObject`", async () => {
  const provider = asSwift(
    objc.NSItemProvider.alloc()
      .init(),
    NSItemProvider,
  );
  // TypeScript has no way to write a C enum's value yet, though the call takes this.
  provider.registerObject(
    { ofClass: Swift.String, visibility: { rawValue: 0n } as never },
    (completion) => {
      completion("made", null);
      return null;
    },
  );
  const { promise, resolve } = Promise.withResolvers<unknown>();
  provider.loadObject({ ofClass: Swift.String }, (value, error) => {
    resolve(error ?? value);
  });
  expect(await promise).toBe("made");
});

test("a closure of Apple's that a closure is given can be called: `ImageRenderer.render`", () => {
  const { symbols: cg } = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", {
    CGColorSpaceCreateDeviceRGB: { args: [], returns: FFIType.u64 },
    CGBitmapContextCreate: {
      args: [
        FFIType.ptr,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u32,
      ],
      returns: FFIType.u64,
    },
  });
  const pixels = new Uint8Array(10 * 10 * 4);
  let size: unknown;
  ImageRenderer({ content: Color.red.frame({ width: 10, height: 10 }) }).render((asked, draw) => {
    size = asked;
    // RGBA, premultiplied.
    const context = {
      _ptr: cg.CGBitmapContextCreate(
        ptr(pixels),
        10n,
        10n,
        8n,
        40n,
        cg.CGColorSpaceCreateDeviceRGB(),
        1,
      ) as bigint,
    };
    expect(() => draw(context)).toThrow("expected CGContextRef, not { _ptr }");
    draw(asSwift(context, CGContextRef));
  });
  expect(size).toEqual({ width: 10, height: 10 });
  expect(pixels[0]).toBeGreaterThan(200);
  expect([pixels[2]! < 120, pixels[3]]).toEqual([true, 255]);
});

test("a static property of a generic type needs its type said", () => {
  expect(() => Swift.MemoryLayout.size).toThrow(
    "Swift.MemoryLayout is generic: say what it is of, as in specialized(MemoryLayout, …).size",
  );
  expect(specialized(Swift.MemoryLayout, Swift.Int).size).toBe(8);
  // Of several types, each its own.
  expect(() => MeasurementFormatUnitUsage.person).toThrow(
    "specialized(MeasurementFormatUnitUsage, …).person",
  );
  // From a protocol that it conforms to.
  expect(() => Swift.SIMD4.zero).toThrow("specialized(SIMD4, …).zero");
  expect(specialized(Swift.SIMD4, Swift.Float).zero.description).toBe(
    "SIMD4<Float>(0.0, 0.0, 0.0, 0.0)",
  );
  expect(Reflect.get(Swift.SIMD4, "nonsense")).toBeUndefined();
  // Another type's protocol has one, and JavaScript's functions do.
  expect(Reflect.get(Swift.Array, "name")).toBeUndefined();
  // `SIMD` has it for numbers.
  expect(() => specialized(Swift.SIMDMask, specialized(Swift.SIMD4, Swift.Int32)).zero).toThrow(
    /^\.zero: needs /,
  );
});
