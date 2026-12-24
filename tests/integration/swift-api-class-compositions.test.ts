/** `any KeyPath<Root, Value> & Sendable`: an object that is of a class and conforms to protocols. */
import { describe, expect, test } from "bun:test";
import { KeyPathComparator, PredicateExpressions } from "tswift/Foundation";
import * as Swift from "tswift/Swift";
import { toSwiftValue } from "tswift/internal/value";
import { keyPath, swift } from "tswift/internal/swiftui/swift";

describe.if(process.platform === "darwin")("a class and protocols", () => {
  test("says what the class's own parameters are", () => {
    const byLength = KeyPathComparator(keyPath(Swift.String, "count"));
    expect(swift.types.name(toSwiftValue(byLength).metadata)).toBe("KeyPathComparator<String>");
    const sorted = Swift.Array(["banana", "fig", "pear"])
      .sorted({ using: byLength });
    expect([sorted.first, sorted.last]).toEqual(["fig", "banana"]);
  });

  test("an object of it comes back", () => {
    const path = PredicateExpressions.KeyPath({
      root: PredicateExpressions.Value("fig"),
      keyPath: keyPath(Swift.String, "count"),
    }).keyPath;
    expect(swift.types.name(toSwiftValue(path).metadata)).toContain("KeyPath<String, Int>");
  });

  test("refuses an object of another class", () => {
    // @ts-expect-error Not a key path.
    expect(() => KeyPathComparator("count")).toThrow("KeyPath");
  });
});
