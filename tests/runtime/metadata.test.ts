/** Metadata Swift has to be asked for: of generic types, and of the types that
 *  stand for a protocol's associated types. */
import { describe, expect, test } from "bun:test";
import { functionCatalog } from "tswift/_functions";
import { associatedType } from "tswift/internal/runtime/associated-type";
import { enumCase } from "tswift/internal/runtime/field-reflection";
import { boundMetadata } from "tswift/internal/runtime/generic-metadata";
import { nativeWords } from "tswift/internal/runtime/native-bytes";
import { sharedRuntime } from "tswift/internal/runtime/shared";
import { TypeResolver } from "tswift/internal/runtime/swift-types";
import { VWT } from "tswift/internal/runtime/vwt";
import { swift } from "tswift/internal/swiftui/swift";

const rt = sharedRuntime();
const type = (name: string, ...args: bigint[]): bigint => swift.types.nominal(name, args);
const bound = (name: string, ...args: bigint[]): bigint =>
  boundMetadata(rt, swift.types.descriptor(name)!, args, name);
const Int = type("Swift.Int");
const String = type("Swift.String");

describe("a type's layout", () => {
  test.each([
    ["Swift.Int", 8, 8, 8],
    ["Swift.Bool", 1, 1, 1],
    ["Swift.Double", 8, 8, 8],
    ["Swift.String", 16, 16, 8],
  ])("%s", (name, size, stride, alignment) => {
    expect(VWT.of(type(name))).toMatchObject({ size, stride, alignment, isCopyable: true });
  });
});

describe("a generic type", () => {
  test("a struct, with a table for what it requires", () => {
    const dictionary = bound("Swift.Dictionary", String, Int);
    expect(swift.types.name(dictionary)).toBe("Dictionary<String, Int>");
    expect(bound("Swift.Dictionary", String, Int)).toBe(dictionary);
  });

  test("a class", () => {
    swift.types.descriptor("Combine.PassthroughSubject");
    expect(swift.types.name(bound("Combine.PassthroughSubject", Int, type("Swift.Never")))).toBe(
      "PassthroughSubject<Int, Never>",
    );
  });

  test("a requirement of something its parameter gives", () => {
    // `FlattenSequence<Base> where Base.Element: Sequence`
    const nested = type("Swift.Array", type("Swift.Array", Int));
    expect(swift.types.name(bound("Swift.FlattenSequence", nested))).toBe(
      "FlattenSequence<Array<Array<Int>>>",
    );
  });

  test("refuses arguments it cannot have", () => {
    expect(() => bound("Swift.Dictionary", Int)).toThrow("has 2 generic parameters, not 1");
    expect(() => bound("Swift.Set", type("SwiftUI.AnyView"))).toThrow("does not conform");
  });
});

describe("an associated type", () => {
  const of = (base: bigint, protocol: string, name: string): bigint =>
    associatedType(
      rt,
      base,
      swift.types.requireWitness(base, protocol),
      swift.types.descriptor(protocol)!,
      name,
    );

  test("is the very metadata the type has elsewhere", () => {
    expect(of(type("Swift.Array", Int), "Swift.Sequence", "Element")).toBe(Int);
    expect(of(type("Swift.Array", String), "Swift.Sequence", "Element")).toBe(String);
  });

  test("of an associated type", () => {
    expect(
      of(of(type("Swift.Array", Int), "Swift.Sequence", "Element"), "Swift.Strideable", "Stride"),
    ).toBe(Int);
  });

  test("that the protocol does not have", () => {
    expect(() => of(type("Swift.Array", Int), "Swift.Sequence", "Elephant")).toThrow(
      "no associated type Elephant",
    );
  });
});

describe("enums", () => {
  test("a case's index and whether it carries anything", () => {
    const optional = type("Swift.Optional", Int);
    expect(enumCase(optional, "some")).toMatchObject({ index: 0, hasType: true });
    expect(enumCase(optional, "none")).toMatchObject({ index: 1, hasType: false });
    expect(enumCase(optional, "perhaps")).toBeNull();
  });

  test("the case of one with a single value", () => {
    const vwt = VWT.of(Int);
    const memory = rt.alloc(16);
    const words = nativeWords(memory, 2);
    words[0] = 42n;
    vwt.storeEnumTagSinglePayload(memory, 0, 1, Int);
    expect([vwt.getEnumTagSinglePayload(memory, 1, Int), words[0]]).toEqual([0, 42n]);
    vwt.storeEnumTagSinglePayload(memory, 1, 1, Int);
    expect(vwt.getEnumTagSinglePayload(memory, 1, Int)).toBe(1);
    rt.dealloc(memory);
  });
});

// Swift reads a list where it expects one, and stops the program.
test("a type of any number of others, or of a number, cannot be made from types", () => {
  const int = swift.types.nominal("Swift.Int", []);
  expect(() => bound("SwiftUI.TupleContent", int)).toThrow(
    "SwiftUI.TupleContent takes any number of types",
  );
  expect(() => bound("Swift.InlineArray", int, int)).toThrow(
    "Swift.InlineArray takes a number as a parameter",
  );
});

test("a type that this system does not have says so", () => {
  const { symbol, ...rest } = functionCatalog.descriptors["SwiftUI.Text"]!;
  const types = new TypeResolver(rt, {
    "SwiftUI.Later": { ...rest, symbol: symbol.replace("4TextV", "5LaterV") },
  });
  expect(() => types.descriptor("SwiftUI.Later")).toThrow(/^SwiftUI\.Later is not on macOS \d+/);
});
