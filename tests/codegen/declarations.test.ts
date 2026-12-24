/**
 * What the compiler's tree of an interface says of its declarations, and how a
 * value of each type is passed.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { Declarations } from "tswift/internal/codegen/declarations";
import { loadImportedModules } from "tswift/internal/codegen/imported-names";
import { Passing } from "tswift/internal/codegen/passing";
import type { SwiftType } from "tswift/internal/codegen/swift-type";
import { functionCatalog, skippedFunctions } from "tswift/_functions";

const { functions } = functionCatalog;
const nominal = (name: string, ...args: SwiftType[]): SwiftType => ({
  k: "nominal",
  name,
  ...(args.length > 0 ? { args } : {}),
});
const anyError: SwiftType = { k: "existential", protocols: ["Swift.Error"] };

describe.if(process.platform === "darwin")("an interface as the compiler reads it", () => {
  let declarations: Declarations;
  let passing: Passing;
  beforeAll(async () => {
    declarations = await Declarations.read(
      ["Swift", "_Concurrency"],
      await loadImportedModules(["CoreFoundation"]),
    );
    passing = new Passing(declarations);
  }, 120_000);

  const byAddress = (type: SwiftType): boolean => passing.byAddress(type, () => false);

  test("types have the names that symbols give them", () => {
    // `_Concurrency` is `Swift` in symbols, which no flag of its interface says.
    expect(declarations.nominal("Swift.Task")?.module).toBe("_Concurrency");
    expect(declarations.nominal("_Concurrency.Task")).toBeUndefined();
  });

  test("an associated type of a type that is known is a type that is known", () => {
    const stride: SwiftType = {
      k: "member",
      base: { k: "param", depth: 0, index: 0 },
      name: "Stride",
      protocol: "Swift.Strideable",
    };
    const array = declarations.nominal("Swift.Array")!;
    expect(declarations.applied(stride, array, [nominal("Swift.Int")])).toEqual(
      nominal("Swift.Int"),
    );
  });

  test("a value goes by address if its layout is not known, or it must have one", () => {
    expect(byAddress(nominal("Swift.Int"))).toBe(false);
    expect(byAddress(nominal("Swift.Array", { k: "param", depth: 0, index: 0 }))).toBe(false);
    expect(byAddress(nominal("Swift.Optional", { k: "param", depth: 0, index: 0 }))).toBe(true);
    expect(byAddress(nominal("Swift.Range", nominal("Swift.Int")))).toBe(false);
    expect(byAddress(nominal("Swift.Substring"))).toBe(false);
    expect(byAddress(nominal("Swift.AnyHashable"))).toBe(true);
    expect(byAddress(nominal("Swift.ContinuousClock"))).toBe(true);
  });

  test("any Error is one reference, and other protocols' values go by address", () => {
    expect(byAddress(anyError)).toBe(false);
    expect(byAddress(nominal("Swift.Optional", anyError))).toBe(false);
    expect(byAddress({ k: "existential", protocols: [] })).toBe(true);
  });
});

describe.if(process.platform === "darwin")("the catalog made from it", () => {
  test("a function is as new as the types it is in", () => {
    expect(
      functions["Charts.AnnotationOverflowResolution.Boundary"]!.automatic![0]!.introduced,
    ).toBe("14.0");
    expect(functions["SwiftUI.Section"]!.collapsible![0]!.introduced).toBe("10.15");
  });

  test("a class's property is set without changing the reference to it", () => {
    expect(functions["SwiftUI.ImageRenderer"]!["isOpaque="]![0]!.mutating).toBeUndefined();
  });

  test("a type that only a superclass is required of is not a protocol", () => {
    const requirement = functions["Foundation.Measurement"]!.converted![0]!.requirements.at(-1)!;
    expect(requirement).toMatchObject({
      k: "superclass",
      to: { k: "nominal", name: "__C.NSDimension" },
    });
  });

  test("a property without a getter of its own has its type's parameters", () => {
    expect(functions["Swift.UnsafePointer"]!.pointee![0]!.generics).toEqual([1]);
  });

  test("a function that is internal to its module is not one to call", () => {
    expect(functions["CoreGraphics"]!.CGFloatNearlyEqualToFloat).toBeUndefined();
  });

  test("a subscript is two functions, and what it assigns is passed first", () => {
    const { subscript, setSubscript } = functions["Swift.Dictionary"]!;
    expect(subscript!.map((f) => f.params.map((p) => p.label))).toContainEqual(["", "default"]);
    const setter = setSubscript!.find((f) => f.params.length === 3)!;
    expect([setter.params.map((p) => p.label), setter.passed, setter.mutating]).toEqual([
      ["", "default", ""],
      [2, 0, 1],
      true,
    ]);
  });

  test("only those of a type with a number as a parameter are left out", () => {
    expect(
      skippedFunctions
        .filter((s) => /\.(?:subscript|setSubscript)\(/.test(s))
        .filter((s) => !s.startsWith("Swift.InlineArray.")),
    ).toEqual([]);
  });

  test("one with a label twice is skipped with that as the reason", () => {
    expect(skippedFunctions).toContain(
      "Swift.MutableSpan.swapAt(unchecked:unchecked:): two arguments labelled unchecked, which an object cannot hold",
    );
  });
});
