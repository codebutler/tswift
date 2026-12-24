/** Kinds of value an app passes to Swift and gets back. */
import { describe, expect, test } from "bun:test";
import {
  EmptyMapContent,
  Map as SwiftUIMap,
  MapStyle,
  Marker,
  PointOfInterestCategories,
} from "tswift/_MapKit_SwiftUI";
import * as C from "tswift/__C";
import {
  FormatStyle,
  LocalizedStringResource,
  Measurement,
  MeasurementFormatUnitUsage,
  URL as SwiftURL,
} from "tswift/Foundation";
import { asSwift, equal, specialized } from "tswift";
import {
  Button,
  Circle,
  Color,
  ColorScheme,
  Font,
  ForEach,
  GridItem,
  Group,
  Image,
  Label,
  LazyVGrid,
  localized,
  localizedKey,
  PrimitiveButtonStyle,
  ScrollView,
  ShareLink,
  SharePreview,
  SymbolVariants,
  Text,
  ToolbarItem,
  Transition,
  View,
  ViewModifier,
  VStack,
  when,
  withAnimation,
} from "tswift/SwiftUI";
import { String as SwiftString } from "tswift/Swift";
import { NSColor } from "tswift/objc/AppKit/NSColor";
import { NSUnitArea } from "tswift/objc/Foundation/NSUnitArea";
import { NSUnitLength } from "tswift/objc/Foundation/NSUnitLength";
import { NSUnitTemperature } from "tswift/objc/Foundation/NSUnitTemperature";
import { MKMapItem } from "tswift/objc/MapKit/MKMapItem";
import { toSwiftValue } from "tswift/internal/value";
import { swift } from "tswift/internal/swiftui/swift";
import { measureView } from "../helpers/measure-view";

const typeOf = (value: unknown): string => swift.types.name(toSwiftValue(value as never).metadata);
const size = (view: unknown): [number, number] => measureView(view as never);

describe("values crossing to Swift", () => {
  test("an enum case with several labelled values", () => {
    expect(
      typeOf(GridItem(GridItem.Size.adaptive({ minimum: 220, maximum: 290 }), { spacing: 14 })),
    ).toBe("GridItem");
  });

  test("comparing Swift values", () => {
    expect(equal(ColorScheme.dark, ColorScheme.dark)).toBe(true);
    expect(equal(ColorScheme.dark, ColorScheme.light)).toBe(false);
    expect(equal(Color.red, ColorScheme.light)).toBe(false);
    expect(() =>
      equal(
        VStack(() => []),
        VStack(() => []),
      ),
    ).toThrow("Equatable");
  });

  test("Swift's members of a number", () => {
    expect(asSwift(1234.5).formatted()).toBe("1,234.5");
  });

  test("a localized string with values in it", () => {
    expect(SwiftString({ localized: localized`up to ${"300 m"}`, comment: "An – elevation" })).toBe(
      "up to 300 m",
    );
    expect(SwiftString({ localized: localized`${3n} items, ${"100%"}` })).toBe("3 items, 100%");
    const width = (text: Text): number => size(text)[0];
    expect(width(Text(localizedKey`${12n} items`))).toBe(width(Text({ verbatim: "12 items" })));
    expect(
      width(Text(localizedKey`You earned the ${LocalizedStringResource("Sahara")} badge!`)),
    ).toBe(width(Text({ verbatim: "You earned the Sahara badge!" })));
    // Text may be a String, an AttributedString or a LocalizedStringResource.
    expect(width(Text(localizedKey`Remove ${"2023 Trip"}`))).toBe(
      width(Text({ verbatim: "Remove 2023 Trip" })),
    );
  });

  test("a measurement, formatted", () => {
    const style = FormatStyle.measurement({
      width: specialized(Measurement, NSUnitLength).FormatStyle.UnitWidth.abbreviated,
      usage: specialized(MeasurementFormatUnitUsage, NSUnitLength).asProvided,
    });
    const height = Measurement({ value: 4400, unit: NSUnitLength.meters });
    expect(typeOf(height)).toBe("Measurement<NSUnitLength>");
    expect(height.formatted(style)).toBe("4,400 m");
    const area = Measurement({ value: 1, unit: NSUnitArea.acres });
    expect(() => area.formatted(style)).toThrow("Measurement<NSUnitArea>");
  });

  // Its width is a default only the client library has, in the same extension.
  test("a measurement whose format leaves everything out", () => {
    const freezing = Measurement({ value: 0, unit: NSUnitTemperature.celsius });
    expect(
      freezing.formatted(
        FormatStyle.measurement({
          usage: specialized(MeasurementFormatUnitUsage, NSUnitTemperature).asProvided,
        }),
      ),
    ).toBe("0°C");
    expect(freezing.formatted(FormatStyle.measurement())).toMatch(/^(32°F|0°C)$/);
  });

  test("several views in a container every builder has", () => {
    class Mine extends View {
      body() {
        return Text("a");
      }
    }
    expect(typeOf(Group(() => [new Mine(), Text("b")]))).toStartWith("Group<TupleView<");
    expect(typeOf(ForEach([1, 2], (n) => Group(() => [new Mine(), Text(`${n}`)])))).toEndWith(
      "AnyView>",
    );
    // @ts-expect-error a marker is not a view
    expect(() => VStack(() => [Text("a"), EmptyMapContent()])).toThrow(
      "holds EmptyMapContent, which is not a View",
    );
  });

  test("a transition whose initializer assigns its fields", () => {
    expect(typeOf(Transition.symbolEffect)).toBe("SymbolEffectTransition");
  });

  test("a protocol's requirement is what the value's own type does", () => {
    const shape = Circle().path({
      in: { origin: { x: 0, y: 0 }, size: { width: 10, height: 20 } },
    });
    expect(shape.boundingRect).toEqual({ origin: { x: 0, y: 5 }, size: { width: 10, height: 10 } });
  });

  test("a function that belongs to no type", () => {
    let ran = 0;
    expect(
      withAnimation(() => {
        ran++;
        return "done";
      }),
    ).toBe("done");
    expect(ran).toBe(1);
  });

  test("a member of a generic struct passed by address", () => {
    const framed = Text("a").frame({ minWidth: 30 });
    expect(typeOf(Reflect.get(framed, "content"))).toBe("Text");
    expect(typeOf(Reflect.get(framed.frame({ minWidth: 40 }), "content"))).toBe(
      "ModifiedContent<Text, _FlexFrameLayout>",
    );
    class Boxed extends ViewModifier {
      body(content: View) {
        return content;
      }
    }
    const modified = framed
      .modifier(new Boxed())
      .modifier(new Boxed());
    expect(size(modified)[0]).toBe(30);
  });

  test("an empty list of map content, given an example", () => {
    const list = ForEach(
      [] as MKMapItem[],
      {
        example: () =>
          MKMapItem.alloc()
            .init(),
      },
      (item) => Marker({ item }),
    );
    expect(typeOf(list)).toMatch(/^ForEach<.*Marker</);
  });

  test("an enum case's values have the defaults it declares", () => {
    const row = (item: GridItem): number =>
      size(
        LazyVGrid({ columns: [item, GridItem(GridItem.Size.fixed(48))] }, () => [
          Color.red.frame({ height: 10 }),
          Color.red,
        ]),
      )[1];
    expect(typeOf(GridItem.Size.flexible())).toBe("Size");
    expect(row(GridItem(GridItem.Size.flexible()))).toBe(
      row(GridItem(GridItem.Size.flexible({ minimum: 10, maximum: Infinity }))),
    );
    expect(typeOf(GridItem.Size.adaptive({ minimum: 20 }))).toBe("Size");
  });

  test("a localized resource as a label", () => {
    expect(typeOf(Label(LocalizedStringResource("Map"), { systemImage: "map" }))).toBe(
      "Label<Text, Image>",
    );
  });

  test("a name that is both a property and a function", () => {
    expect(typeOf(Button("Go", () => {}).buttonStyle(PrimitiveButtonStyle.glass))).toContain(
      "Button",
    );
    expect(typeOf(PrimitiveButtonStyle.glass)).toBe("GlassButtonStyle");
    expect(
      typeOf(MapStyle.standard({ pointsOfInterest: PointOfInterestCategories.excludingAll })),
    ).toBe("MapStyle");
    expect(typeOf(MapStyle.standard)).toBe("MapStyle");
  });

  test("a plain property keeps its value, and its function is reached with $", () => {
    const url = SwiftURL({ string: "https://example.com/a%20b" })!;
    expect(url.path).toBe("/a b");
    expect(url.$path({ percentEncoded: true })).toBe("/a%20b");
  });

  test("a type's static member is not its instances'", () => {
    expect(typeOf(SymbolVariants.fill)).toBe("SymbolVariants");
    expect(typeOf(SymbolVariants.fill.circle)).toBe("SymbolVariants");
  });

  test("a share link to one item", () => {
    const image = Image("a");
    expect(
      typeOf(ShareLink({ item: image, preview: SharePreview("Name", { icon: image }) })),
    ).toStartWith("ShareLink<CollectionOfOne<Image>, ");
  });

  test("an Objective-C object", () => {
    const fill = Color({ nsColor: NSColor.secondarySystemFillColor });
    expect(size(fill.frame({ width: 10, height: 20 }))).toEqual([10, 20]);
    const item = MKMapItem.mapItemForCurrentLocation();
    expect(typeOf(Marker({ item }))).toContain("Marker");
    expect(
      size(ForEach([item], { id: (i) => i }, () => Color.red.frame({ width: 5, height: 5 }))),
    ).toEqual([5, 5]);
  });

  test("a selection that is empty at first says what it will hold", () => {
    const selection = { value: null, type: C.MKMapItem };
    expect(typeOf(SwiftUIMap({ selection }, () => EmptyMapContent()))).toContain("Map");
  });

  test("content is Swift's own type whichever way a condition goes", () => {
    const optional = (on: boolean): unknown => when(on, () => Text("A").font(Font.title));
    expect(typeOf(optional(true))).toBe(typeOf(optional(false)));
    expect(typeOf(optional(false))).toStartWith("Optional<");
    const either = (on: boolean): unknown =>
      when(
        on,
        () => Color.red.frame({ width: 3, height: 3 }),
        () =>
          Color.red
            .frame({ width: 7, height: 4 })
            .padding(1),
      );
    expect(typeOf(either(true))).toBe(typeOf(either(false)));
    expect(typeOf(either(true))).toStartWith("_ConditionalContent<");
    expect([size(either(true)), size(either(false))]).toEqual([
      [3, 3],
      [9, 6],
    ]);
    const list = (on: boolean): unknown =>
      VStack({ spacing: 0 }, () => [
        Color.red.frame({ width: 3, height: 3 }),
        when(on, () => Color.red.frame({ width: 5, height: 5 })),
      ]);
    expect([size(list(true)), size(list(false))]).toEqual([
      [5, 8],
      [3, 3],
    ]);
  });

  test("toolbar content can be conditional", () => {
    const bar = (on: boolean): unknown =>
      ScrollView(() => Text("x")).toolbar(() => [
        when(on, () => ToolbarItem(() => Text("a"))),
        ToolbarItem(() => Text("b")),
      ]);
    expect(typeOf(bar(true))).toBe(typeOf(bar(false)));
  });

  test("content for a value that may be missing", () => {
    const shown = (name: string | null): unknown =>
      when(
        name,
        (n) => Color.red.frame({ width: n.length, height: 1 }),
        () => Color.red.frame({ width: 9, height: 9 }),
      );
    expect(typeOf(shown("abc"))).toBe(typeOf(shown(null)));
    expect([size(shown("abc")), size(shown(null))]).toEqual([
      [3, 1],
      [9, 9],
    ]);
  });

  test("only null and undefined are missing: zero and an empty string are values", () => {
    const given: unknown[] = [];
    const shown = (value: number | string | null | undefined): unknown =>
      when(
        value,
        (v) => {
          given.push(v);
          return Color.red.frame({ width: 3, height: 3 });
        },
        () => Color.red.frame({ width: 9, height: 9 }),
      );
    expect([0, "", null, undefined].map((v) => size(shown(v)))).toEqual([
      [3, 3],
      [3, 3],
      [9, 9],
      [9, 9],
    ]);
    expect(given).toEqual([0, ""]);
  });

  test("a missing value's content does not run, and takes no room", () => {
    let runs = 0;
    const shown = (name: string | null): unknown =>
      VStack({ spacing: 0 }, () => [
        Color.red.frame({ width: 3, height: 3 }),
        when(name, () => {
          runs += 1;
          return Color.red.frame({ width: 5, height: 5 });
        }),
      ]);
    expect([size(shown(null)), runs]).toEqual([[3, 3], 0]);
    expect([size(shown("a")), runs]).toEqual([[5, 8], 1]);
  });

  test("map content leaves out what is missing", () => {
    expect(
      typeOf(SwiftUIMap(() => [null, Marker("A", { coordinate: { latitude: 1, longitude: 2 } })])),
    ).toContain("Marker");
    expect(typeOf(SwiftUIMap(() => [null]))).toContain("EmptyMapContent");
  });

  test("a view's namespaces are its own, and stay the same", () => {
    const seen: unknown[] = [];
    class Glass extends View {
      first = this.namespace();
      second = this.namespace();
      count = this.state(0);
      body() {
        seen.push(
          [this.first.value, this.second.value].map(
            (id) => (id as unknown as { hashValue: number }).hashValue,
          ),
        );
        return (
          Text(`${this.count.value}`)
            .glassEffectID("a", { in: this.first.value })
            .matchedGeometryEffect({ id: "a", in: this.second.value })
        );
      }
    }
    size(new Glass());
    const [first] = seen as number[][];
    expect(first![0]).not.toBe(first![1]);
    for (const again of seen) expect(again).toEqual(first);
  });
});
