/**
 * The catalog of callable functions: declarations joined to exported symbols.
 */
import { describe, expect, test } from "bun:test";
import { compareRequirements } from "tswift/internal/codegen/function-catalog";
import {
  demangleTrees,
  exportedSymbols,
  frameworkTbd,
  functionFromTree,
  librariesOf,
} from "tswift/internal/codegen/symbol-catalog";
import { UnsupportedType, type SwiftType } from "tswift/internal/codegen/swift-type";
import { functionCatalog, skippedFunctions } from "tswift/_functions";

const view = functionCatalog.functions["SwiftUI.View"]!;

describe.if(process.platform === "darwin")("function catalog", () => {
  // Its errors are in an extension that says nothing of it.
  test("what is in an extension of a type that macOS no longer has is not there", () => {
    const { functions, descriptors } = functionCatalog;
    expect(
      [...Object.keys(functions), ...Object.keys(descriptors)].filter((n) =>
        n.startsWith("FoundationModels.SystemLanguageModel.Adapter"),
      ),
    ).toEqual([]);
    expect(functions["FoundationModels.SystemLanguageModel"]).toBeDefined();
  });

  test("requirements sort the way every exported signature is written", () => {
    const symbols = exportedSymbols(frameworkTbd("SwiftUI"));
    let checked = 0;
    const wrong: string[] = [];
    demangleTrees(symbols).forEach((tree, i) => {
      try {
        const fn = functionFromTree(symbols[i]!, tree);
        if (!fn) return;
        const split = fn.extensionRequirements.length;
        for (const written of [fn.requirements.slice(0, split), fn.requirements.slice(split)]) {
          if (written.length < 2) continue;
          checked++;
          const sorted = [...written].sort((a, b) => compareRequirements(a, b));
          if (sorted.some((r, j) => r !== written[j])) wrong.push(symbols[i]!);
        }
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
      }
    });
    expect(checked).toBeGreaterThan(500);
    expect(wrong).toEqual([]);
  });

  test("whatever gives `some P` has a symbol that says which type that is", () => {
    const exported = new Set(
      functionCatalog.frameworks.flatMap((f) => librariesOf(f).flatMap((l) => l.symbols())),
    );
    const own = Object.values(functionCatalog.functions)
      .flatMap((byName) =>
        Object.values(byName)
          .flat(),
      )
      .filter((f) => f.result.k === "opaque" && f.client === undefined);
    expect(
      own
        .filter((f) => !exported.has(f.descriptor ?? `${f.symbol}QOMQ`))
        .map((f) => f.symbol),
    ).toEqual([]);
    expect(own.filter((f) => f.descriptor).length).toBeGreaterThan(50);
  });

  test("a property wrapper's projected value has a symbol with a `$` in it", () => {
    expect(
      functionCatalog.functions["SwiftUI.ToggleStyleConfiguration"]!.$isOn?.map((f) => f.kind),
    ).toEqual(["getter"]);
    expect(skippedFunctions.filter((s) => /\.\$\w+: no symbol$/.test(s))).toEqual([]);
  });

  test("an override leads nowhere of its own: the superclass's method finds it", () => {
    expect(
      skippedFunctions.filter(
        (s) => s.startsWith("SwiftUI.NSHosting") && s.endsWith(": no symbol"),
      ),
    ).toEqual([]);
    expect(
      functionCatalog.functions["Foundation.JSONEncoder"]!.encode!.map((f) =>
        f.symbol.endsWith("Tj"),
      ),
    ).toContain(true);
  });

  test("frame's omitted arguments are nil and centre", () => {
    const frame = view.frame!.find((f) => f.params[0]?.label === "minWidth")!;
    expect(
      frame.params
        .slice(0, -1)
        .map((p) => p.default),
    ).toEqual(Array(6).fill({ k: "literal", value: null }));
    const centre = frame.params.at(-1)!.default!;
    expect(centre.k === "call" && functionCatalog.defaults[centre.symbol]).toMatchObject({
      client: "SwiftUICore",
      params: [],
      generics: [],
      result: { k: "nominal", name: "SwiftUI.Alignment" },
    });
  });

  test("a container that requires nothing of its content says which builder makes it", () => {
    const { functions, builders } = functionCatalog;
    const inits = functions["SwiftUI.Group"]!.init!.filter(
      (f) =>
        f.params.length === 1 && f.params[0]!.label === "content" && f.requirements.length === 0,
    );
    const named = inits.flatMap((f) =>
      f.params.flatMap((p) => (p.type.k === "function" ? [p.type.builder] : [])),
    );
    expect(named).toEqual(["SwiftUI.ViewBuilder"]);
    // Views first: the others are from another module's extensions.
    expect(builders["SwiftUI.ViewBuilder"]![0]).toBe("SwiftUI.View");
    expect(builders["SwiftUI.ViewBuilder"]).toContain("SwiftUI.ToolbarContent");
  });

  test("a resilient type goes by address, a frozen one by value", () => {
    const named = (type: SwiftType) =>
      type.k === "nominal" ? { name: type.name, byAddress: type.byAddress } : null;
    const glass = view.glassEffect![0]!;
    expect(named(glass.params[0]!.type)).toEqual({ name: "SwiftUI.Glass", byAddress: true });
    const disabled = view.disabled![0]!;
    expect(named(disabled.params[0]!.type)).toEqual({ name: "Swift.Bool", byAddress: undefined });
  });

  test("overloads that differ only by requirements are kept apart", () => {
    const symbols = view.toolbar!.flatMap((f) => f.symbol ?? []);
    expect(new Set(symbols).size).toBe(symbols.length);
    const content = view.toolbar!.filter(
      (f) => f.params.length === 1 && f.params[0]!.label === "content",
    );
    expect(
      content
        .map((f) => f.requirements.flatMap((r) => (r.k === "conforms" ? [r.protocol] : [])))
        .sort(),
    ).toEqual([
      ["SwiftUI.View", "SwiftUI.ToolbarContent"],
      ["SwiftUI.View", "SwiftUI.View"],
    ]);
  });

  test("members that two modules give one type are kept apart", () => {
    const symbols = functionCatalog.functions["Swift.Int"]!._arg!.map((f) => f.symbol!);
    const modules = demangleTrees(symbols).map(
      (tree, i) => functionFromTree(symbols[i]!, tree)!.module,
    );
    expect(modules.sort()).toEqual(["Foundation", "SwiftUI"]);
  });

  test("what a function is passed is there to pass", () => {
    const { functions, defaults, paths, descriptors } = functionCatalog;
    const members = (of: typeof functions) =>
      Object.values(of)
        .flatMap((own) =>
          Object.values(own)
            .flat(),
        );
    const all = [...members(functions), ...Object.values(defaults), ...members(paths)];
    const wrong = all.filter((f) =>
      (f.hidden ?? []).some((h) => {
        if (h[0] === "self") return f.self === undefined;
        if (h[0] === "type") return h[2] >= (f.generics[h[1]] ?? 0);
        const r = f.requirements[h[1]];
        return r?.k !== "conforms" || descriptors[r.protocol] === undefined;
      }),
    );
    expect(wrong.map((f) => f.symbol)).toEqual([]);
    // Every table a protocol's requirement needs is among them.
    const short = all.filter(
      (f) =>
        f.requirement &&
        f.requirements.some(
          (r, i) =>
            r.k === "conforms" &&
            descriptors[r.protocol] !== undefined &&
            !f.hidden!.some((h) => h[0] === "table" && h[1] === i),
        ),
    );
    expect(short.map((f) => f.symbol)).toEqual([]);
  });

  test("a setter of the client library takes what it is given, as every setter does", () => {
    const [setter] = functionCatalog.functions["Swift.UnsafeMutablePointer"]!["pointee="]!;
    expect(setter).toMatchObject({ client: "Swift", kind: "setter" });
    expect(setter!.params[0]!.consumed).toBe(true);
  });

  test("a function that gives a default has every generic parameter it mentions", () => {
    const wrong = Object.entries(functionCatalog.defaults)
      .filter(([, fn]) =>
        [
          ...JSON.stringify([fn.params, fn.result, fn.requirements])
            .matchAll(/"depth":(\d+),"index":(\d+)/g),
        ].some(([, depth, index]) => Number(index) >= (fn.generics[Number(depth)] ?? 0)),
      );
    expect(wrong.map(([symbol]) => symbol)).toEqual([]);
  });

  test("a function compiled into its callers is in the client library", () => {
    const [plain] = functionCatalog.functions["SwiftUI.PrimitiveButtonStyle"]!.plain!;
    expect(plain).toMatchObject({
      client: "SwiftUI",
      isStatic: true,
      kind: "getter",
      result: { k: "nominal", name: "SwiftUI.PlainButtonStyle" },
    });
  });

  test("a type imported from C is matched by its exact name", () => {
    const paths = functionCatalog.functions["SwiftUI.Path"]!.init!.map((f) =>
      JSON.stringify(f.params.map((p) => p.type)),
    );
    expect(paths.filter((p) => p.includes("CGPathRef"))).toHaveLength(1);
    expect(paths.filter((p) => p.includes("CGMutablePathRef"))).toHaveLength(1);
    expect(functionCatalog.imported["__C.CGPathRef"]).toBe("foreign");
  });

  test("what Swift adds to an imported class is found by the class's C name", () => {
    const session = functionCatalog.functions["__C.NSURLSession"]!;
    expect(
      session.data!.map((f) => [
        f.async,
        f.self,
        f.params
          .map((p) => p.label)
          .join(),
      ]),
    ).toEqual([
      [true, "reference", "for,delegate"],
      [true, "reference", "from,delegate"],
      [true, "reference", "for"],
      [true, "reference", "from"],
    ]);
    // A Swift type nested in it is Swift's own, with a layout that can change.
    const bytes = session.bytes!.find((f) => f.params[0]!.label === "from")!.result;
    expect(bytes.k === "tuple" && bytes.elements[0]).toEqual({
      k: "nominal",
      name: "__C.NSURLSession.AsyncBytes",
      byAddress: true,
    });
  });

  test("a typealias inside a generic type is what it stands for", () => {
    const components = functionCatalog.functions["SwiftUI.DatePicker"]!.init!.flatMap((f) =>
      f.params.filter((p) => p.label === "displayedComponents"),
    );
    expect(components.length).toBeGreaterThan(4);
    for (const p of components)
      expect(p.type.k === "nominal" && p.type.name).toBe("SwiftUI.DatePickerComponents");
  });

  test("a protocol's requirement is not its extension's default", () => {
    const both = functionCatalog.functions["SwiftUI.ReferenceFileDocument"]!.writableContentTypes!;
    expect(
      both
        .map((f) => f.requirement ?? false)
        .sort(),
    ).toEqual([false, true]);
  });

  test("an extension's requirements are part of its members' signatures", () => {
    const header = functionCatalog.functions["SwiftUI.Section"]!.init!.find(
      (f) =>
        f.symbol &&
        f.params
          .map((p) => p.label)
          .join() === "content,header" &&
        JSON.stringify(f.params)
          .includes("TableHeaderRowContent") === false &&
        f.requirements.some((r) => r.k === "conforms" && r.protocol === "SwiftUI.TableRowContent"),
    )!;
    // `where Parent == TableHeaderRowContent<V, H>` leaves Parent with nothing to pass.
    expect(
      header.requirements
        .filter((r) => r.k === "conforms")
        .map((r) => [r.type, r.protocol]),
    ).toEqual([
      [{ k: "param", depth: 0, index: 1 }, "SwiftUI.TableRowContent"],
      [{ k: "param", depth: 1, index: 1 }, "SwiftUI.View"],
    ]);
  });

  // swiftc -emit-silgen drops `ID: Hashable` from such a function's signature:
  // Identifiable already declares `associatedtype ID: Hashable`.
  test("a conformance an associated type guarantees is not passed", () => {
    const [identified, keyed] = functionCatalog.functions["SwiftUI.ForEach"]!.init!.filter(
      (f) => f.client === "SwiftUICore",
    );
    const protocols = (fn: typeof identified): string[] =>
      fn!.requirements.flatMap((r) => (r.k === "conforms" ? [r.protocol] : []));
    expect(protocols(identified)).toEqual(["Swift.RandomAccessCollection", "Swift.Identifiable"]);
    expect(protocols(keyed)).toEqual(["Swift.RandomAccessCollection", "Swift.Hashable"]);
  });

  test("an initializer's signature includes its type's", () => {
    const init = functionCatalog.functions["SwiftUI.NavigationStack"]!.init!;
    for (const fn of init) {
      expect(fn.generics[0]).toBe(2);
      expect(fn.requirements.some((r) => r.k === "conforms" && r.protocol === "SwiftUI.View")).toBe(
        true,
      );
    }
  });

  test("a property that can be set has a setter, which takes the new value", () => {
    const [setter] = functionCatalog.functions["SwiftUI.EnvironmentValues"]!["font="]!;
    expect(setter).toMatchObject({ kind: "setter", mutating: true, params: [{ label: "" }] });
    expect(functionCatalog.functions["SwiftUI.EnvironmentValues"]!["resetFocus="]).toBeUndefined();
  });

  test("`T...` is an array Swift takes several values for", () => {
    const { type } = view.toolbarVisibility![0]!.params.find((p) => p.label === "for")!;
    expect(type).toMatchObject({ k: "nominal", name: "Swift.Array", variadic: true });
  });

  test("a builder's arguments say what its content has to be", () => {
    const { learned } = functionCatalog.functions["SwiftUI.TabView"]!.init!.find(
      (f) =>
        f.params
          .map((p) => p.label)
          .join() === "selection,content" && f.learned,
    )!;
    expect(learned).toEqual([
      {
        k: "same",
        type: { k: "param", depth: 0, index: 0 },
        to: {
          k: "member",
          base: expect.anything() as SwiftType,
          name: "TabValue",
          protocol: "SwiftUI.TabContent",
        },
      },
    ]);
  });

  test("who owns an argument is what its function says", () => {
    const set = functionCatalog.functions["Swift.Set"]!;
    // `insert(_: __owned Element)`, `contains(_: Element)`, `init(minimumCapacity: Int)`.
    expect(set.insert![0]!.params[0]!.consumed).toBe(true);
    expect(set.contains![0]!.params[0]!.consumed).toBeUndefined();
    expect(
      set.init!.find((f) => f.params[0]?.label === "minimumCapacity")!.params[0]!.consumed,
    ).toBe(true);
    // `init(action: @escaping () -> Void, label: () -> Label)`: a closure that
    // cannot escape is only lent, to an initializer too.
    const button = functionCatalog.functions["SwiftUI.Button"]!.init!.find(
      (f) =>
        f.params
          .map((p) => p.label)
          .join() === "action,label",
    )!;
    expect(button.params.map((p) => p.consumed)).toEqual([true, undefined]);
    // `__consuming func makeIterator()` takes the array itself.
    expect(functionCatalog.functions["Swift.Set"]!.makeIterator![0]!.consuming).toBe(true);
    expect(set.contains![0]!.consuming).toBeUndefined();
  });

  test("what is left out is what someone could call", () => {
    // `@usableFromInline internal` is not for callers; `Span` is.
    expect(
      skippedFunctions.filter((s) => s.startsWith("Swift._StringGuts._allocateForDeconstruct")),
    ).toEqual([]);
    expect(functionCatalog.functions["Swift._StringGuts"]?._allocateForDeconstruct).toBeUndefined();
    expect(skippedFunctions.some((s) => s.startsWith("Swift.Span."))).toBe(true);
  });

  test("a value of a protocol that is one type is passed as that type is", () => {
    const appending = functionCatalog.functions["Swift._AppendKeyPath"]!.appending!;
    expect(new Set(appending.map((f) => f.self))).toEqual(new Set(["reference"]));
    // `where Self : KeyPath<Root, Value>`, a class with arguments.
    expect(appending.filter((f) => f.requirements.some((r) => r.k === "superclass"))).toHaveLength(
      1,
    );
    expect(appending).toHaveLength(9);
  });

  test("each builder makes one value of several in its own way", () => {
    const { blocks } = functionCatalog;
    expect(blocks["SwiftUI.View"]).toEqual({ k: "tuple", type: "SwiftUI.TupleView" });
    expect(blocks["Charts.ChartContent"]).toEqual({ k: "pack", type: "Charts.BuilderTuple" });
    expect(blocks["SwiftUI.TabContent"]).toEqual({
      k: "builder",
      type: "SwiftUI.TabContentBuilder",
    });
  });

  test("a C enum's raw type is known, and whether it is an option set", () => {
    const { raws } = functionCatalog;
    expect(raws["__C.NSDataBase64DecodingOptions"]).toEqual({ type: "Swift.UInt", options: true });
    expect(raws["__C.NSURLRequestCachePolicy"]).toEqual({ type: "Swift.UInt" });
  });
});
