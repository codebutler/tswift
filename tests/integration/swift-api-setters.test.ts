/** Properties whose setter Apple ships only as source, so the client library assigns them. */
import { describe, expect, test } from "bun:test";
import * as Swift from "tswift/Swift";
import { RectangleCornerRadii } from "tswift/SwiftUI";
import { specialized } from "tswift/internal/swiftui/swift";

describe.if(process.platform === "darwin")("a setter without a symbol", () => {
  test("changes a value", () => {
    const radii = RectangleCornerRadii({ topLeading: 1, topTrailing: 2 });
    radii.topLeading = 8;
    expect([radii.topLeading, radii.topTrailing].map(Number)).toEqual([8, 2]);
  });

  test("writes through a pointer", () => {
    const pointer = specialized(Swift.UnsafeMutablePointer, Swift.String).allocate({
      capacity: 1n,
    });
    pointer.initialize({ to: "a string that is too long to be stored inline" });
    pointer.pointee = "another one, also too long to be stored inline";
    expect(pointer.pointee).toBe("another one, also too long to be stored inline");
    pointer.deinitialize({ count: 1n });
    pointer.deallocate();
  });
});
