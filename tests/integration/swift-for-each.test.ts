import { describe, expect, test } from "bun:test";
import { ForEach } from "tswift/internal/swiftui/for-each";
import { now } from "tswift/internal/runtime/function-call";
import { swift } from "tswift/internal/swiftui/swift";
import { type SwiftValueHolder, toSwiftValue } from "tswift/internal/value";
import { hostingView } from "tswift/SwiftUI";
import { objc } from "tswift/objc";
import type { SwiftValue } from "tswift/internal/value";

const text = (s: string): unknown => swift.take(swift.call("SwiftUI.Text", "init", [s]));

function fittingSize(view: SwiftValue): { width: number } {
  objc.import("AppKit");
  const { width } = hostingView({ _swiftValue: view }).fittingSize;
  return { width: Number(width) };
}

describe("ForEach over TypeScript values", () => {
  test("rows are views, whatever the elements are", () => {
    const list = toSwiftValue(
      ForEach(
        [
          { id: 1, name: "a" },
          { id: 2, name: "b" },
        ],
        (e) => text(e.name),
      ),
    );
    expect(swift.types.name(list.metadata)).toStartWith("ForEach<");
    expect(swift.types.name(list.metadata)).toContain("AnyView");
  });

  test("a row can be several views", () => {
    const grid = (rows: (name: string) => unknown): unknown =>
      swift.take(
        swift.call("SwiftUI.HStack", "init", [{ spacing: 0 }, () => ForEach(["a", "b"], rows)]),
      );
    const width = (view: unknown): number =>
      fittingSize(toSwiftValue(view as SwiftValueHolder)).width;
    const one = width(grid((name) => text(name)));
    expect(width(grid((name) => [text(name), text(name)]))).toBeCloseTo(2 * one, 0);
  });

  test("an empty list is still a ForEach", () => {
    const list = toSwiftValue(ForEach([] as { id: number }[], () => text("never")));
    expect(swift.types.name(list.metadata)).toStartWith("ForEach<");
  });
});

describe("bindings", () => {
  // `path:` takes a NavigationPath or a collection of one type of value.
  test("an overload is chosen by what a binding holds", () => {
    const root = (): unknown => text("root");
    const erased = { value: swift.take(swift.call("SwiftUI.NavigationPath", "init", [])) };
    const numbers = { value: swift.array(swift.types.nominal("Swift.Int", []), [1n, 2n]) };
    const made = (path: { readonly value: unknown }): string =>
      swift.types.name(
        now(swift.call("SwiftUI.NavigationStack", "init", [{ path }, root]))!.metadata,
      );
    expect(made(erased)).toStartWith("NavigationStack<NavigationPath, ");
    expect(made(numbers)).toStartWith("NavigationStack<Array<");
  });
});
