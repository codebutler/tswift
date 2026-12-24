/** `tswift/SwiftUI`: Apple's module, with what TypeScript has in place of the
 *  compiler's part, under Swift's names. */
import { expect, test } from "bun:test";
import * as Apple from "tswift/internal/api/SwiftUI";
import * as SwiftUI from "tswift/SwiftUI";
import {
  AnyView,
  Binding,
  ForEach,
  hostingView,
  Text,
  View,
  ViewModifier,
  VStack,
} from "tswift/SwiftUI";

class Row extends View {
  constructor(private readonly title: string) {
    super();
  }

  body(): View {
    return Text(this.title);
  }
}

const height = (view: View): number => hostingView(view).fittingSize.height;
/** How high `count` lines are, one below the other. */
const lines = (count: number): number =>
  height(VStack({ spacing: 0 }, () => Array.from({ length: count }, () => Text("a"))));

test("everything of Apple's is there, and the same but for what TypeScript writes itself", () => {
  const here = new Map(Object.entries(SwiftUI));
  const other = Object.entries(Apple)
    .filter(([name, value]) => here.get(name) !== value)
    .map(([name]) => name);
  expect(other.sort()).toEqual(["ForEach", "State", "View", "ViewModifier"]);
});

test("View is a class to extend, and any view", () => {
  const views: View[] = [new Row("a"), Text("b"), AnyView(Text("c"))];
  for (const view of views) expect(view).toBeInstanceOf(View);
  expect(views.map((view) => view instanceof Row)).toEqual([true, false, false]);
  for (const value of [undefined, null, 1, "a", {}, SwiftUI.Color.red.description])
    expect(value instanceof View).toBe(false);
});

test("a modifier written in TypeScript is a ViewModifier, and a view is not", () => {
  class Loud extends ViewModifier {
    body(content: View): View {
      return content.bold();
    }
  }
  expect(new Loud()).toBeInstanceOf(ViewModifier);
  expect(Text("a") instanceof ViewModifier).toBe(false);
  expect(height(Text("a").modifier(new Loud()))).toBeGreaterThan(0);
});

test("ForEach takes a JavaScript array, and what Swift's does", () => {
  const made = {
    array: ForEach(["a", "b", "c"], (title) => Text(title)),
    withId: ForEach(["a", "b", "c"], { id: (title) => title }, (title) => new Row(title)),
    subviews: ForEach(
      { subviews: VStack(() => [Text("a"), Text("b"), Text("c")]) },
      (subview) => subview,
    ),
  };
  expect(height(VStack({ spacing: 0 }, () => [made.array]))).toBe(lines(3));
  expect(height(VStack({ spacing: 0 }, () => [made.withId]))).toBe(lines(3));
  expect(height(VStack({ spacing: 0 }, () => [made.subviews]))).toBe(lines(3));
  for (const each of Object.values(made)) expect(each).toBeInstanceOf(ForEach);
});

test("Binding is Swift's, and the type of what a view is given", () => {
  expect(Binding.constant(true)).toBeInstanceOf(Binding);
  class Switch extends View {
    constructor(private readonly on: Binding<boolean>) {
      super();
    }

    body(): View {
      return Text(this.on.value ? "one\ntwo" : "one");
    }
  }
  expect(height(new Switch({ value: true }))).toBeGreaterThan(height(new Switch({ value: false })));
});
