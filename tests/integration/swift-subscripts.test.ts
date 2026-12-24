/** A subscript is two functions: `subscript(…)` reads, and
 *  `setSubscript(…, value)` assigns. */
import { describe, expect, test } from "bun:test";
import { functionCatalog } from "tswift/_functions";
import * as Swift from "tswift/Swift";
import { AttributeContainer, AttributedString, AttributeScopes } from "tswift/Foundation";
import { toSwiftValue } from "tswift/internal/value";
import { specialized, swift } from "tswift/internal/swiftui/swift";
import { Recipe, Shelf } from "../fixtures/generated/testownlibrary";
import { Cards, Counted, Grid, labelled, liveCounted } from "../fixtures/generated/testtypes";

const ints = (...values: bigint[]) =>
  swift.take(swift.array(swift.types.nominal("Swift.Int", []), values)) as Swift.Array<number>;

describe("a subscript", () => {
  test("of Swift's own types", () => {
    const list = ints(1n, 2n, 3n);
    expect(list.subscript(1n)).toBe(2);
    list.setSubscript(1n, 20n);
    expect([list.subscript(1n), list.count]).toEqual([20, 3]);
    expect(list.subscript({ lowerBound: 1n, upperBound: 3n }).count).toBe(2);
  });

  test("of a dictionary, with a default, and nil to remove", () => {
    const dict = specialized(Swift.Dictionary, Swift.String, Swift.Int)({ minimumCapacity: 4n });
    dict.setSubscript("a", 5n);
    dict.setSubscript("c", { default: 1n }, 7n);
    expect([
      dict.subscript("a"),
      dict.subscript("b"),
      dict.subscript("b", { default: 9n }),
      dict.subscript("c"),
    ]).toEqual([5, null, 9, 7]);
    dict.setSubscript("a", null);
    expect([dict.subscript("a"), dict.count]).toEqual([null, 1]);
  });

  test("of another library, by index and by range", () => {
    const shelf = Shelf([Recipe({ id: 1, title: "Soup" }), Recipe({ id: 2, title: "Pie" })]);
    expect(shelf.subscript(1n).title).toBe("Pie");
  });

  test("with labels, several arguments, and one that is generic", () => {
    const grid = Grid(3n);
    grid.setSubscript(1n, 2n, 7n);
    expect([grid.subscript(1n, 2n), grid.subscript(2n, 1n)]).toEqual([7, 0]);
    expect(grid.subscript(9n, { orElse: () => -1n })).toBe(-1);
    grid.setSubscript(0n, { orElse: () => 1n }, 5n);
    expect(grid.subscript(0n, 0n)).toBe(5);
    expect(grid.subscript({ describing: "x" })).toBe("x of 3");
    expect(Grid.subscript("wide")).toBe("a wide grid");
  });

  test("there is only source of", () => {
    const grid = Grid(3n);
    grid.setSubscript({ source: 4n }, 8n);
    expect([grid.subscript({ source: 4n }), grid.subscript(1n, 1n)]).toEqual([8, 8]);
  });

  test("keeps what it is given, and only that", () => {
    const before = liveCounted();
    const grid = Grid(1n);
    for (let i = 0; i < 5; i++) grid.setSubscript({ held: 0n }, BigInt(i));
    expect(grid.subscript({ held: 0n })).toBe(4);
    expect(liveCounted()).toBe(Number(before) + 1);
  });

  test("there is only source of, which is given an object", () => {
    const before = Number(liveCounted());
    const grid = Grid(1n);
    for (let i = 0; i < 5; i++) {
      const counted = Counted(BigInt(i));
      grid.setSubscript({ kept: 0n }, counted);
      expect(counted.n).toBe(i);
      toSwiftValue(counted).destroy();
    }
    expect(liveCounted()).toBe(before + 1);
    grid.setSubscript({ kept: 0n }, null);
    expect(liveCounted()).toBe(before);
  });

  test("that is exported, which is given objects", () => {
    const before = Number(liveCounted());
    const cards = Cards();
    const [near, value] = [Counted(1n), Counted(2n)];
    for (let i = 0; i < 3; i++) cards.setSubscript({ near }, value);
    const given = cards.subscript({ near });
    expect([near.n, value.n, given.n]).toEqual([1, 2, 2]);
    for (const object of [near, value, given]) toSwiftValue(object).destroy();
    expect(liveCounted()).toBe(before + 2);
    toSwiftValue(cards).destroy();
    expect(liveCounted()).toBe(before);
  });

  test("whose getter changes the value", () => {
    const cards = Cards();
    expect([cards.subscript({ counting: 2n }), cards.subscript({ counting: 3n })]).toEqual([2, 5]);
  });

  test("that gives some collection", () => {
    const some = Cards().subscript({ some: "ab", times: 3n });
    // A `String` is a collection too, and would be one of JavaScript's.
    expect(typeof some !== "string" && some.count).toBe(3);
  });

  // `any P` comes back as what it holds, whose own subscript would be taken.
  test("of a protocol's requirement, which is given an object", () => {
    const cards = toSwiftValue(labelled());
    const required = (name: string) =>
      swift
        .members(cards, name)
        .filter((f) => f.requirement);
    expect(
      [required("subscript"), required("setSubscript")].map((all) => all.map((f) => f.context)),
    ).toEqual([["testtypes.Labelled"], ["testtypes.Labelled"]]);
    const read = (key: string) =>
      swift.take(swift.callMember(cards, "subscript", [key], required("subscript"))) as Counted;
    const made = read("four");
    expect(made.n).toBe(4);
    toSwiftValue(made).destroy();
    const before = Number(liveCounted());
    const nine = Counted(9n);
    for (let i = 0; i < 3; i++)
      void swift.callMember(cards, "setSubscript", ["x", nine], required("setSubscript"));
    const kept = read("x");
    expect(kept.n).toBe(9);
    for (const object of [nine, kept]) toSwiftValue(object).destroy();
    // The value, and the one that the setter makes of the name.
    expect(liveCounted()).toBe(before + 2);
    cards.destroy();
    expect(liveCounted()).toBe(before);
  });

  test("of a protocol's requirement that is only lent, and one with a setter", () => {
    const requirement = (protocol: string, name: string) =>
      functionCatalog.functions[protocol]![name]!.filter((f) => f.params[0]!.type.k === "member");
    const [at] = requirement("Swift.Collection", "subscript");
    expect(at!.client).toBe("Swift");
    const list = toSwiftValue(ints(4n, 5n, 6n));
    expect(swift.take(swift.callMember(list, "subscript", [1n], [at!]))).toBe(5);
    void swift.callMember(
      list,
      "setSubscript",
      [1n, 50n],
      requirement("Swift.MutableCollection", "setSubscript"),
    );
    expect(swift.take(swift.callMember(list, "subscript", [1n], [at!]))).toBe(50);
  });

  // Whether `{ rawValue }` fits is known from the type that comes before it.
  test("whose value is one of C's, by the type that is given first", () => {
    const { InlinePresentationIntentAttribute, LinkAttribute } =
      AttributeScopes.FoundationAttributes;
    const attributes = AttributeContainer();
    attributes.setSubscript(InlinePresentationIntentAttribute, { rawValue: 2n });
    expect(attributes.subscript(InlinePresentationIntentAttribute)).toEqual({ rawValue: 2 });
    attributes.setSubscript(InlinePresentationIntentAttribute, null);
    expect(attributes.subscript(InlinePresentationIntentAttribute)).toBeNull();
    expect(() => {
      attributes.setSubscript(LinkAttribute, { rawValue: 2n } as never);
    }).toThrow("should be Self.Value, not { rawValue }");
  });

  test("of what a function gives as some collection", () => {
    const { characters } = AttributedString("abc");
    expect(characters.subscript(characters.startIndex)).toBe("a");
  });
});
