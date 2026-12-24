/**
 * The shapes of Swift calls the generated API has to be able to write, one
 * test for each. What this file type-checks is part of the test.
 */
import { describe, expect, test } from "bun:test";
import * as Swift from "tswift/Swift";
import { NSString } from "tswift/__C";
import { Chart, LineMark, PlottableValue, PointMark, RuleMark } from "tswift/Charts";
import { PassthroughSubject } from "tswift/Combine";
import { SHA256, type SHA256Digest, SymmetricKey, SymmetricKeySize } from "tswift/CryptoKit";
import { CocoaError, Data, IntegerFormatStyle, _convertErrorToNSError } from "tswift/Foundation";
import {
  AppStorage,
  Color,
  ContentUnavailableView,
  DefaultGlassEffectShape,
  Gauge,
  Glass,
  hostingView,
  KeyEquivalent,
  List,
  Path,
  PhaseAnimator,
  PresentationDetent,
  Rectangle,
  SceneStorage,
  Slider,
  Tab,
  Table,
  TableColumn,
  TabSection,
  TabView,
  Text,
  TextField,
  ToolbarPlacement,
  Visibility,
} from "tswift/SwiftUI";
import { objc } from "tswift/objc";
import { swift, specialized } from "tswift/internal/swiftui/swift";
import { bind } from "tswift/internal/swiftui/view";
import { toSwiftValue, type SwiftValueHolder } from "tswift/internal/value";

/** A value's type as Swift prints it. */
const typeOf = (value: SwiftValueHolder): string => swift.types.name(toSwiftValue(value).metadata);

/** Have SwiftUI lay a view out, which runs what it holds. */
const render = (view: SwiftValueHolder): void => {
  objc.import("AppKit");
  expect(Number(hostingView(view).fittingSize.width)).toBeGreaterThan(0);
};

describe("values", () => {
  test("a one-character string is a Character, and what a Character literal makes", () => {
    expect(Swift.Character("é")).toBe("é");
    expect(KeyEquivalent("k").character).toBe("k");
    expect(typeOf(Text("a").keyboardShortcut("s"))).toContain("ModifiedContent");
    expect(() => KeyEquivalent("ab")).toThrow("should be Character");
  });

  test("an array is a set where Swift takes one", () => {
    const set = Swift.Set(["a", "b", "a"]);
    expect(Number(set.count)).toBe(2);
    expect(set.contains("b")).toBe(true);
    Text("a").presentationDetents([PresentationDetent.medium, PresentationDetent.large]);
  });

  test("a variadic parameter takes one value or several", () => {
    const text = Text("a");
    expect(
      typeOf(text.toolbarVisibility(Visibility.hidden, { for: ToolbarPlacement.windowToolbar })),
    ).toBe(
      typeOf(
        text.toolbarVisibility(Visibility.hidden, {
          for: [ToolbarPlacement.windowToolbar, ToolbarPlacement.automatic],
        }),
      ),
    );
    expect(Swift.min(4, 3, 2, 5)).toBe(2);
    // `Set()` is not `Set(arrayLiteral:)` of nothing.
    expect(Number(specialized(Swift.Set, Swift.Int)().count)).toBe(0);
  });

  test("an imported type nested in another is found", () => {
    expect(Number(Data({ base64Encoded: "aGVsbG8=" })!.count)).toBe(5);
    expect(Data({ base64Encoded: "?" })).toBeNull();
  });
});

describe("choosing an overload", () => {
  test("by what a stored type has to be", () => {
    expect(AppStorage({ wrappedValue: true }, "calls-bool").wrappedValue).toBe(true);
    expect(AppStorage({ wrappedValue: 4n }, "calls-int").wrappedValue).toBe(4);
    expect(AppStorage({ wrappedValue: 1.5 }, "calls-double").wrappedValue).toBe(1.5);
    expect(AppStorage({ wrappedValue: "x" }, "calls-string").wrappedValue).toBe("x");
    expect(typeOf(SceneStorage({ wrappedValue: "x" }, "calls-string"))).toBe(
      "SceneStorage<String>",
    );
  });

  test("by how many arguments a closure takes", () => {
    const text = Text("a");
    const one = text.onDrop({ of: ["public.text"], isTargeted: null }, () => true);
    const two = text.onDrop({ of: ["public.text"], isTargeted: null }, (_items, _at) => true);
    expect([typeOf(one), typeOf(two)].every((t) => t.length > 0)).toBe(true);
    text.onGeometryChange({
      for: Swift.Double,
      of: (g) => g.size.width,
      action: (_width) => {
        /* one */
      },
    });
    text.onGeometryChange({
      for: Swift.Double,
      of: (g) => g.size.width,
      action: (_old, _new) => {
        /* two */
      },
    });
  });

  test("by what a binding holds", () => {
    const rows = () => Text("a").tag("a");
    const several = { value: specialized(Swift.Set, Swift.String)() };
    expect(typeOf(List({ selection: several }, rows))).toStartWith("List<String, ");
    expect(typeOf(List({ selection: { value: "a" } }, rows))).toStartWith("List<String, ");
  });

  test("with a default argument that is a case of a case's type", () => {
    expect(typeOf(Text("a").popover({ isPresented: { value: false } }, () => Text("b")))).toContain(
      "ModifiedContent",
    );
  });
});

describe("types and their members", () => {
  test("a static function its protocol gives a type", () => {
    const digest = SHA256.hash({ data: Data({ base64Encoded: "aGVsbG8=" })! });
    expect((digest as SHA256Digest).description).toContain(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    expect(Number(SymmetricKey({ size: SymmetricKeySize.bits256 }).bitCount)).toBe(256);
  });

  test("a generic class", () => {
    const seen: string[] = [];
    const subject = specialized(PassthroughSubject, Swift.String, Swift.Never)();
    const subscription = subject.sink({
      receiveValue: (v) => {
        seen.push(String(v));
      },
    });
    subject.send("one");
    subject.send("two");
    expect(seen).toEqual(["one", "two"]);
    subscription.cancel();
    subject.send("three");
    expect(seen).toHaveLength(2);
  });

  test("some arguments of a generic type written out", () => {
    expect(
      typeOf(
        TextField("n", {
          value: { value: 4n },
          format: specialized(IntegerFormatStyle, Swift.Int)(),
        }),
      ),
    ).toBe("TextField<Text>");
  });

  test("`$name` is the function, whether or not a property has its name", () => {
    const data = Data({ base64Encoded: "aGVsbG8=" })!;
    expect(data.$first({ where: (byte) => Number(byte) > 0x68 })).toBe(0x6c);
    expect(
      Swift.stride({ from: 0, to: 5, by: 1 })
        .$first({ where: (n) => Number(n) > 2 }),
    ).toBe(3);
  });

  test("a property is assigned", () => {
    const path = Path();
    path.addRect({ origin: { x: 0, y: 0 }, size: { width: 3, height: 4 } });
    expect(path.boundingRect.size).toEqual({ width: 3, height: 4 });
    const data = Data({ base64Encoded: "aGVsbG8=" })!;
    data.count = 2;
    expect(Number(data.count)).toBe(2);
  });
});

describe("closures", () => {
  test("an inout argument is changed in place", () => {
    const path = Path((p) => {
      p.move({ to: { x: 1, y: 2 } });
      p.addLine({ to: { x: 11, y: 22 } });
    });
    expect(path.boundingRect).toEqual({ origin: { x: 1, y: 2 }, size: { width: 10, height: 20 } });
  });

  test("an inout argument cannot be used after the call", () => {
    let kept: SwiftValueHolder | null = null;
    Path((p) => {
      kept = p;
    });
    expect(() => (kept as unknown as { isEmpty: boolean }).isEmpty).toThrow("only while");
  });
});

describe("builders", () => {
  test("several tabs, and a section of them", () => {
    expect(
      typeOf(
        TabView(() => [
          Tab("A", { systemImage: "a" }, () => Text("a")),
          Tab("B", { systemImage: "b" }, () => Text("b")),
        ]),
      ),
    ).toContain("_TupleTabContent");
    expect(
      typeOf(
        TabView({ selection: { value: "a" } }, () => [
          Tab("A", { systemImage: "a", value: "a" }, () => Text("a")),
          Tab("B", { systemImage: "b", value: "b" }, () => Text("b")),
          TabSection("More", () => [Tab("C", { systemImage: "c", value: "c" }, () => Text("c"))]),
        ]),
      ),
    ).toMatch(/_TupleTabContent<String, .*TabSectionView/);
  });

  test("a chart with several marks", () => {
    const x = PlottableValue.value("x", 1);
    const y = PlottableValue.value("y", 2);
    expect(typeOf(Chart(() => [LineMark({ x, y }), PointMark({ x, y }), RuleMark({ y })]))).toBe(
      "Chart<BuilderTuple<Pack{LineMark, PointMark, RuleMark}>>",
    );
  });

  test("the columns of a table", () => {
    class Person {
      constructor(
        readonly id: number,
        readonly name: string,
        readonly age: number,
      ) {}
    }
    const people = [new Person(1, "Ada", 36), new Person(2, "Alan", 41)];
    expect(
      typeOf(
        Table(people, () => [
          specialized(TableColumn, Person)("Name", (p: Person) => Text(p.name)),
          specialized(TableColumn, Person)("Age", (p: Person) => Text(String(p.age))),
        ]),
      ),
    ).toContain("TupleTableColumnContent");
  });
});

describe("defaults", () => {
  test("one decides what a parameter is", () => {
    expect(typeOf(ContentUnavailableView({ label: () => Text("a") }))).toBe(
      "ContentUnavailableView<Text, EmptyView, EmptyView>",
    );
    expect(typeOf(Text("a").glassEffect())).toBe(
      typeOf(Text("a").glassEffect(Glass.regular, { in: DefaultGlassEffectShape() })),
    );
    expect(typeOf(Rectangle().strokeBorder())).toContain("ForegroundStyle");
  });

  test("one is a function", () => {
    const animated = Text("a").phaseAnimator([1, 2], { content: (view) => view });
    expect(typeOf(animated)).toContain("Text");
    render(animated);
    render(ContentUnavailableView({ label: () => Text("a") }));
  });

  test("one is of a type that the other closures decide", () => {
    expect(typeOf(Gauge({ value: 0.5 }, () => Text("a")))).toBe(
      "Gauge<Text, EmptyView, EmptyView, EmptyView>",
    );
    render(Gauge({ value: 0.5, label: () => Text("a"), currentValueLabel: () => Text("b") }));
    render(PhaseAnimator([1, 2], { content: () => Text("a") }));
    const level = { value: 0.5 };
    render(Slider({ value: bind(level, "value"), label: () => Text("a") }));
  });

  test("one is the type of what a closure returns", async () => {
    expect(await Swift.withDiscardingTaskGroup(() => "abc")).toBe("abc");
    expect(await Swift.withDiscardingTaskGroup({ returning: Swift.String }, () => "abc")).toBe(
      "abc",
    );
    expect(Number(await Swift.withDiscardingTaskGroup({ returning: Swift.Int }, () => 7))).toBe(7);
  });

  test("a task group, whose function has more arguments than registers", async () => {
    const sum = await Swift.withTaskGroup(
      { of: Swift.Int, returning: Swift.Int },
      async (group) => {
        expect([group.isEmpty, await group.next()]).toEqual([true, null]);
        return 6;
      },
    );
    expect(Number(sum)).toBe(6);
    await expect(
      Swift.withThrowingTaskGroup({ of: Swift.Int, returning: Swift.Int }, () => {
        throw new Error("no");
      }),
    ).rejects.toThrow();
  });

  test("one is a type", () => {
    const [stream] = specialized(Swift.AsyncStream, Swift.Int).makeStream();
    expect(typeOf(stream)).toBe("AsyncStream<Int>");
    // `throwing: any Error.Type` is known without being passed.
    const [throwing, continuation] = Swift.AsyncThrowingStream.makeStream({ of: Swift.Int });
    expect([typeOf(throwing), typeOf(continuation)]).toEqual([
      "AsyncThrowingStream<Int, Error>",
      "Continuation",
    ]);
    expect(swift.types.name(swift.types.nominal("Swift.Error", []))).toBe("Error");
  });

  test("any Error goes in and comes out", () => {
    // It is one reference, where any other protocol's value goes by address.
    for (let i = 0; i < 50; i++) {
      const errors = [
        CocoaError.error(CocoaError.Code.fileNoSuchFile) as Swift.Error,
        Swift.CancellationError(),
      ];
      expect(errors.map(typeOf)).toEqual(["NSError", "CancellationError"]);
      expect(errors.map((e) => _convertErrorToNSError(e)._domain)).toEqual([
        "NSCocoaErrorDomain",
        "Swift.CancellationError",
      ]);
      if (i % 10 === 0) Bun.gc(true);
    }
  });
});

void [NSString, Color];
