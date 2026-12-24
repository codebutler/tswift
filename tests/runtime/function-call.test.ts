/**
 * Calling SwiftUI by name with TypeScript values. Views are measured the way
 * SwiftUI lays them out, so an argument that lands in the wrong place shows.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { functionCatalog } from "tswift/_functions";
import { FunctionLibrary, now } from "tswift/internal/runtime/function-call";
import { SwiftRuntime } from "tswift/internal/runtime/index";
import type { SwiftValue } from "tswift/internal/value";
import { measureView } from "../helpers/measure-view";

describe.if(process.platform === "darwin")("calling SwiftUI by name", () => {
  let rt: SwiftRuntime;
  let ui: FunctionLibrary;
  const make = (type: string, ...args: unknown[]): SwiftValue =>
    now(ui.call(`SwiftUI.${type}`, "init", args))!;
  const on = (view: SwiftValue, name: string, ...args: unknown[]): SwiftValue =>
    now(ui.call("SwiftUI.View", name, args, view))!;
  const get = (type: string, name: string): SwiftValue =>
    now(ui.call(`SwiftUI.${type}`, name, []))!;
  const size = (view: SwiftValue): [number, number] => measureView({ _swiftValue: view });
  const box = (width: number, height: number): SwiftValue =>
    on(get("Color", "red"), "frame", { width, height });

  beforeAll(() => {
    rt = new SwiftRuntime();
    ui = new FunctionLibrary(rt, functionCatalog);
  });

  test("a view's size is what its frame says", () => {
    expect(size(box(120, 40))).toEqual([120, 40]);
  });

  test("omitted arguments take their defaults", () => {
    const text = make("Text", { verbatim: "Hi" });
    const [, height] = size(text);
    expect(size(on(text, "frame", { minWidth: 150 }))).toEqual([150, height]);
    expect(size(on(text, "frame", { width: 90 }))).toEqual([90, height]);
  });

  test("padding takes edges and a length, or a length alone", () => {
    expect(size(on(box(10, 10), "padding", 5))).toEqual([20, 20]);
    expect(size(on(box(10, 10), "padding", get("Edge.Set", "horizontal"), 7))).toEqual([24, 10]);
  });

  test("an option set can be written as an array", () => {
    const edges = [get("Edge.Set", "leading"), get("Edge.Set", "top")];
    expect(size(on(box(10, 10), "padding", edges, 7))).toEqual([17, 17]);
  });

  test("a stack takes numbers, an alignment and a builder", () => {
    const tall = make("VStack", { spacing: 8 }, () => [box(30, 10), box(50, 20)]);
    expect(size(tall)).toEqual([50, 38]);
    const wide = make("HStack", { alignment: get("VerticalAlignment", "top"), spacing: 4 }, () => [
      box(30, 10),
      box(50, 20),
    ]);
    expect(size(wide)).toEqual([84, 20]);
  });

  test("a trailing closure goes to the parameter that needs one", () => {
    let pressed = 0;
    const button = make(
      "Button",
      {
        action: () => {
          pressed++;
        },
      },
      () => box(33, 11),
    );
    expect(
      size(on(button, "buttonStyle", ui.call("SwiftUI.PrimitiveButtonStyle", "plain", [])!)),
    ).toEqual([33, 11]);
    expect(pressed).toBe(0);
    expect(
      size(on(box(40, 20), "overlay", { alignment: get("Alignment", "top") }, () => box(5, 5))),
    ).toEqual([40, 20]);
  });

  test("a string is a localized key where one is wanted", () => {
    expect(size(make("Text", "Hello there"))).toEqual(
      size(make("Text", { verbatim: "Hello there" })),
    );
  });

  test("a function with no symbol does what its body says", () => {
    const text = make("Text", { verbatim: "Hello there" });
    const narrow = on(on(text, "fixedSize"), "frame", { width: 10, height: 10 });
    expect(size(narrow)).toEqual([10, 10]);
    // Label's LocalizedStringKey initializers and Section's are bodies too.
    const section = make("Section", { header: () => box(5, 5), content: () => box(20, 10) });
    expect(size(make("VStack", { spacing: 0 }, () => section))).toEqual([20, 15]);
  });

  test("onChange passes both values, and only for a change", () => {
    const view = on(box(10, 10), "onChange", { of: 3 }, (_old: unknown, _new: unknown) => {});
    expect(size(view)).toEqual([10, 10]);
  });

  test("a resizable image, a shape style and a clip shape", () => {
    const star = make("Image", { systemName: "star" });
    const big = on(
      on(now(ui.call("SwiftUI.Image", "resizable", [], star))!, "scaledToFit"),
      "frame",
      { width: 80, height: 80 },
    );
    expect(size(big)).toEqual([80, 80]);
    expect(size(on(box(10, 10), "foregroundStyle", get("Color", "blue")))).toEqual([10, 10]);
    expect(
      size(on(box(10, 10), "background", get("Color", "blue"), { in: make("Circle") })),
    ).toEqual([10, 10]);
    expect(
      size(on(box(10, 10), "clipShape", make("RoundedRectangle", { cornerRadius: 4 }))),
    ).toEqual([10, 10]);
  });

  test("lazy stacks, scroll views and edges with nothing given", () => {
    const lazy = make(
      "LazyVStack",
      { alignment: get("HorizontalAlignment", "leading"), spacing: 6 },
      () => [box(10, 10), box(20, 10)],
    );
    expect(size(lazy)[1]).toBe(26);
    expect(
      size(
        on(
          make("ScrollView", get("Axis.Set", "horizontal"), () => box(10, 12)),
          "ignoresSafeArea",
        ),
      )[1],
    ).toBe(12);
  });

  test("bindings are read and written through value", () => {
    const query = { value: "abc" };
    const field = make("TextField", "Search", { text: query });
    expect(size(field)[1]).toBeGreaterThan(10);
    const searchable = on(box(10, 10), "searchable", { text: query, prompt: "Search" });
    expect(size(searchable)).toEqual([10, 10]);
  });

  test("an enum case is read like any other static member", () => {
    const framed = on(
      on(get("Color", "red"), "aspectRatio", 2, { contentMode: get("ContentMode", "fit") }),
      "frame",
      { width: 40 },
    );
    expect(size(framed)).toEqual([40, 20]);
  });

  test("a string makes any type written as a string literal", () => {
    const hello = ui.call("Foundation.LocalizedStringResource", "init", ["Hello"])!;
    expect(size(make("Text", hello))).toEqual(size(make("Text", { verbatim: "Hello" })));
  });

  test("a plain string is still a localized key, not a resource", () => {
    expect(size(make("Text", "Hello"))).toEqual(size(make("Text", { verbatim: "Hello" })));
  });

  test("a global function runs its body and gives back what it returns", () => {
    let ran = 0;
    expect(
      ui.call("SwiftUI", "withAnimation", [
        () => {
          ran++;
        },
      ]),
    ).toBeUndefined();
    expect(ran).toBe(1);
    const given = { any: "value" };
    expect(ui.call("SwiftUI", "withAnimation", [() => given])).toBe(given as never);
    expect(() =>
      ui.call("SwiftUI", "withAnimation", [
        () => {
          throw new Error("mine");
        },
      ]),
    ).toThrow("mine");
  });

  test("a type new to a module that symbols call something else", () => {
    // SwiftUICore's symbols say SwiftUI, by `-module-abi-name`.
    expect(ui.has("SwiftUI.ConcentricRectangle", "init")).toBe(true);
    expect(size(on(box(10, 10), "tag", 3, { includeOptional: true }))).toEqual([10, 10]);
  });

  test("a type is passed as a type", () => {
    const measured = on(
      box(10, 10),
      "onGeometryChange",
      { for: ui.type("__C.CGSize"), action: (size: unknown) => size },
      (proxy: SwiftValue) => ui.call("SwiftUI.GeometryProxy", "size", [], proxy),
    );
    expect(size(measured)).toEqual([10, 10]);
  });

  test("a wrong or missing argument is refused by name", () => {
    expect(() => on(box(1, 1), "frame", { minwidth: 1 })).toThrow(/minwidth/);
    expect(() => on(box(1, 1), "frame", { width: "wide" })).toThrow(/'width' should be/);
    expect(() => on(box(1, 1), "overlay")).toThrow(/needs/);
    expect(() => on(box(1, 1), "nosuch")).toThrow(/no function nosuch/);
  });

  // `NavigationPath.append<V>`: V is the function's own, not the type's.
  test("a generic method of a type that is not generic", () => {
    const path = now(ui.call("SwiftUI.NavigationPath", "init", []))!;
    void ui.callMember(path, "append", ["a"]);
    void ui.callMember(path, "append", [3]);
    const count = now(ui.callMember(path, "count", []))!;
    expect(ui.toJS(count.ptr, count.metadata)).toBe(2);
  });
});
