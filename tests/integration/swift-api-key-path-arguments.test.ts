/**
 * Functions given an object of a generic class, a key path most often. The
 * object says what its type's parameters are, and Swift then passes no
 * metadata for them (`considerParameter`, lib/IRGen/GenProto.cpp).
 */
import { describe, expect, test } from "bun:test";
import { BarPlot, Chart, PlottableProjection } from "tswift/Charts";
import { Just } from "tswift/Combine";
import * as Swift from "tswift/Swift";
import { EdgeInsets, hostingView } from "tswift/SwiftUI";
import { toSwiftValue } from "tswift/internal/value";
import { objc } from "tswift/objc";
import { keyPath, specialized, swift } from "tswift/internal/swiftui/swift";

describe.if(process.platform === "darwin")("a function given a key path", () => {
  const length = keyPath(Swift.String, "count");

  test("says where a property is", () => {
    const offset = (name: "top" | "leading" | "bottom" | "trailing"): number =>
      Number(specialized(Swift.MemoryLayout, EdgeInsets).offset({ of: keyPath(EdgeInsets, name) }));
    expect([offset("top"), offset("leading"), offset("bottom"), offset("trailing")]).toEqual([
      0, 8, 16, 24,
    ]);
  });

  test("makes a publisher of what it leads to", () => {
    const received: number[] = [];
    Just("banana")
      .map(length)
      .sink({
        receiveValue: (n: unknown) => {
          received.push(Number(n));
        },
      });
    expect(received).toEqual([6]);
  });

  test("makes a projection a chart can draw", () => {
    const p = specialized(PlottableProjection, Swift.String, Swift.Int).value("Length", length);
    expect(swift.types.name(toSwiftValue(p).metadata)).toBe("PlottableProjection<String, Int>");
    objc.import("AppKit");
    const chart = Chart(() => BarPlot(["pear", "fig", "banana"], { x: p, y: p }));
    expect(Number(hostingView(chart).fittingSize.width)).toBeGreaterThan(0);
  });

  // The function leaves out what the key path says, and the type it returns
  // is made for everything.
  test("returns some type", () => {
    const p = specialized(PlottableProjection, Swift.String, Swift.Int).value("Length", length);
    const labelled = BarPlot(["pear", "fig"], { x: p, y: p }).accessibilityLabel(
      keyPath(Swift.String, "self"),
    );
    objc.import("AppKit");
    expect(swift.types.name(toSwiftValue(labelled).metadata)).toContain("String");
    expect(Number(hostingView(Chart(() => labelled)).fittingSize.width)).toBeGreaterThan(0);
  });
});
