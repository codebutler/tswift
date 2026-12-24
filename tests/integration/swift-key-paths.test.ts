/**
 * Key paths: Swift's `\\Type.property`, made by the compiler for each property.
 */
import { describe, expect, test } from "bun:test";
import { Data, Date, JSONEncoder, URL, URLRequest } from "tswift/Foundation";
import * as Swift from "tswift/Swift";
import { ColorScheme, EnvironmentValues, List, Text } from "tswift/SwiftUI";
import { functionCatalog } from "tswift/_functions";
import type { SwiftValue } from "tswift/internal/value";
import { toSwiftValue, type SwiftValueHolder } from "tswift/internal/value";
import { View } from "tswift/internal/swiftui/view";
import { mounted } from "../helpers/mounted";
import { keyPath, specialized, swift } from "tswift/internal/swiftui/swift";

const typeOf = (value: SwiftValueHolder): string => swift.types.name(toSwiftValue(value).metadata);

describe("keyPath", () => {
  test("its class says what it is of, and whether it can be written through", () => {
    expect(typeOf(keyPath(EnvironmentValues, "colorScheme"))).toBe(
      "WritableKeyPath<EnvironmentValues, ColorScheme>",
    );
    expect(typeOf(keyPath(EnvironmentValues, "isPresented"))).toBe(
      "KeyPath<EnvironmentValues, Bool>",
    );
    expect(typeOf(keyPath(Data, "count"))).toMatch(/KeyPath<Data, Int>/);
  });

  test("of a generic type, and of what a protocol gives", () => {
    expect(typeOf(keyPath(specialized(Swift.ClosedRange, Swift.Int), "lowerBound"))).toBe(
      "KeyPath<ClosedRange<Int>, Int>",
    );
    expect(typeOf(keyPath(Swift.Int, "bitWidth"))).toBe("KeyPath<Int, Int>");
    expect(typeOf(keyPath(Swift.String, "self"))).toBe("WritableKeyPath<String, String>");
  });

  test("every one a type has comes from the declaration closest to it", () => {
    const { Array: List, Dictionary, Set: Unique, Int, String: Str, Range } = Swift;
    const kindOf = (name: string): string | undefined => functionCatalog.descriptors[name]?.kind;
    const found = [
      specialized(List, Int),
      specialized(Dictionary, Str, Int),
      specialized(Unique, Str),
      specialized(Range, Int),
      Str,
      Int,
      Data,
      Date,
      URL,
      URLRequest,
      EnvironmentValues,
      Text,
      JSONEncoder,
    ].map((type) => {
      const root = swift.typeNamed(type);
      const names = new Set(
        Object.entries(functionCatalog.paths)
          .flatMap(([context, own]) =>
            swift.types.isAvailable(context) &&
            (kindOf(context) === "protocol"
              ? swift.types.witness(root, context) !== 0n
              : swift.types.isA(root, context))
              ? Object.keys(own)
              : [],
          ),
      );
      let count = 0;
      for (const name of names) {
        let path: SwiftValue;
        try {
          path = swift.keyPath(root, name);
        } catch (e) {
          // One only for some of the types a declaration is for.
          if (e instanceof TypeError && e.message.includes(`has no property ${name} that`))
            continue;
          throw e;
        }
        count++;
        expect(swift.types.arguments(path.metadata, 2, "Swift.KeyPath")[0]).toBe(root);
      }
      return [swift.types.name(root), count] as const;
    });
    expect(found.filter(([, count]) => count === 0)).toEqual([]);
    expect(Object.fromEntries(found)["Array<Int>"]).toBeGreaterThan(10);
  });

  test("two put together", () => {
    const joined = keyPath(URLRequest, "httpBody").appending({
      path: keyPath(specialized(Swift.Optional, Data), "debugDescription"),
    });
    expect(typeOf(joined!)).toBe("KeyPath<URLRequest, String>");
    // One of `Data`, where the first leads to a `Data?`.
    expect(() =>
      keyPath(URLRequest, "httpBody").appending({ path: keyPath(Data, "count") }),
    ).toThrow("should be KeyPath<");
  });

  test("a name the type does not have", () => {
    expect(() => keyPath(EnvironmentValues, "colourScheme" as never)).toThrow(
      "EnvironmentValues has no property colourScheme that a key path can name",
    );
  });

  test("the same one is equal, and outlives what made it", async () => {
    const one = keyPath(EnvironmentValues, "colorScheme");
    for (let i = 0; i < 200; i++) {
      keyPath(EnvironmentValues, "colorScheme");
      if (i % 20 === 0) Bun.gc(true);
      if (i % 50 === 0) await Bun.sleep(0);
    }
    expect(
      swift.equal(toSwiftValue(one), toSwiftValue(keyPath(EnvironmentValues, "colorScheme"))),
    ).toBe(true);
    expect(swift.equal(toSwiftValue(one), toSwiftValue(keyPath(EnvironmentValues, "locale")))).toBe(
      false,
    );
  });
});

describe("in a view", () => {
  test("sets the environment", () => {
    const seen: boolean[] = [];
    class Reader extends View {
      scheme = this.environmentValue<ColorScheme>("colorScheme");
      body() {
        seen.push(swift.equal(toSwiftValue(this.scheme.value), toSwiftValue(ColorScheme.dark)));
        return Text("");
      }
    }
    for (const scheme of [ColorScheme.dark, ColorScheme.light])
      mounted(new Reader().environment(keyPath(EnvironmentValues, "colorScheme"), scheme)).close();
    expect(new Set(seen.slice(0, 1))).toEqual(new Set([true]));
    expect(seen.at(-1)).toBe(false);
    // @ts-expect-error SwiftUI only lets this one be read.
    expect(() => Text("").environment(keyPath(EnvironmentValues, "isPresented"), true)).toThrow(
      "should be WritableKeyPath<",
    );
  });

  test("says what a row is known by", () => {
    const rows: unknown[] = [];
    const names = ["one", "two", "three"];
    const row = (name: unknown) => {
      rows.push(name);
      return Text(name as string);
    };
    mounted(List(names, { id: keyPath(Swift.String, "self") }, row)).close();
    expect(new Set(rows)).toEqual(new Set(["one", "two", "three"]));
    expect(typeOf(List(names, { id: keyPath(Swift.String, "count") }, row))).toBe(
      "List<Never, ForEach<Array<String>, Int, AnyView>>",
    );
  });
});
