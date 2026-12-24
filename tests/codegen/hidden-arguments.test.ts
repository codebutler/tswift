/** Which metadata and witness tables a function is passed, as the compiler names them. */
import { describe, expect, test } from "bun:test";
import {
  hiddenArguments,
  hiddenNames,
  passedBefore,
  witnessArguments,
} from "tswift/internal/codegen/hidden-arguments";
import type { Requirement, SwiftType } from "tswift/internal/codegen/swift-type";

const param = (depth: number, index: number): SwiftType => ({ k: "param", depth, index });
const conforms = (type: SwiftType, protocol: string): Requirement => ({
  k: "conforms",
  type,
  protocol,
});
const element: SwiftType = {
  k: "member",
  base: param(0, 0),
  name: "Element",
  protocol: "Swift.Sequence",
};

describe("hiddenNames", () => {
  test("are the arguments of the compiler's code that have a name", () => {
    expect(
      hiddenNames(
        'swiftcc void (ptr noalias sret(%T1A) captures(none) %0, ptr %1, ptr %Data, ptr %"some P.P", ptr %Data.Element.Hashable, ptr noalias swiftself %2)',
      ),
    ).toEqual(["Data", "some P.P", "Data.Element.Hashable"]);
    expect(
      hiddenNames(
        'swiftcc i64 (ptr %"Box<A, B>", ptr noalias swiftself captures(none) dereferenceable(24) %0)',
      ),
    ).toEqual(["Box<A, B>"]);
    expect(hiddenNames(String.raw`swiftcc void (ptr %"\CF\84_1_0.Error")`)).toEqual([
      "τ_1_0.Error",
    ]);
    expect(
      hiddenNames(
        "swiftcc void (ptr noalias sret(<{ %Ts16IndexingIteratorV.26, %TSi }>) captures(none) %0, ptr %Element)",
      ),
    ).toEqual(["Element"]);
    expect(hiddenNames("swiftcc void (<2 x float> %0, i64 %1, ptr %T)")).toEqual(["T"]);
  });
});

describe("hiddenArguments", () => {
  const fn = {
    context: "Chart",
    generics: [2, 1],
    names: [["Data", "Value"], [null]],
    requirements: [
      conforms(param(0, 0), "Swift.Sequence"),
      conforms(param(0, 1), "Charts.Plottable"),
      conforms(element, "Swift.Hashable"),
      conforms(param(1, 0), "Charts.Plottable"),
    ],
  };

  test("everything, when nothing is told by an argument", () => {
    expect(
      hiddenArguments(fn, [
        "Data",
        "Value",
        "some Plottable",
        "Data.Sequence",
        "Value.Plottable",
        "Data.Element.Hashable",
        "some Plottable.Plottable",
      ]),
    ).toEqual([
      ["type", 0, 0],
      ["type", 0, 1],
      ["type", 1, 0],
      ["table", 0],
      ["table", 1],
      ["table", 2],
      ["table", 3],
    ]);
  });

  test("not what one tells", () => {
    expect(hiddenArguments(fn, ["Value.Plottable", "τ_1_0.Plottable"])).toEqual([
      ["table", 1],
      ["table", 3],
    ]);
    expect(hiddenArguments(fn, [])).toEqual([]);
  });

  test("the type of the value it is called on, in place of its parameters", () => {
    expect(
      hiddenArguments(fn, ["Chart<Data, Value>", "some Plottable", "some Plottable.Plottable"]),
    ).toEqual([["self"], ["type", 1, 0], ["table", 3]]);
  });

  test("of a type in one that has parameters", () => {
    const inner = { context: "Outer.Inner", generics: [1], names: [["T"]], requirements: [] };
    expect(hiddenArguments(inner, ["Outer<Box<T>>.Inner"])).toEqual([["self"]]);
  });

  test("a protocol out of order is found by its name", () => {
    expect(hiddenArguments(fn, ["Value.Plottable", "Data.Sequence"])).toEqual([
      ["table", 1],
      ["table", 0],
    ]);
  });

  test("LLVM numbers the second of a name", () => {
    const two = { context: "Two", generics: [2], names: [[null, null]], requirements: [] };
    expect(hiddenArguments(two, ["some P", "some P1"])).toEqual([
      ["type", 0, 0],
      ["type", 0, 1],
    ]);
  });

  test("what could be one or another is refused, as is what is neither", () => {
    const two = { context: "Two", generics: [2], names: [[null, null]], requirements: [] };
    expect(() => hiddenArguments(two, ["some P"])).toThrow("some P");
    expect(() => hiddenArguments(fn, ["Data", "Other"])).toThrow("Other");
    expect(() => hiddenArguments(fn, ["Other"])).toThrow("Other");
    expect(() => hiddenArguments(fn, ["Other<Data, Value>"])).toThrow("Other");
  });
});

describe("witnessArguments", () => {
  const conforms = (depth: number, protocol: string) =>
    ({ k: "conforms", type: { k: "param", depth, index: 0 }, protocol }) as const;
  const all = (): boolean => true;

  test("Self and its table come last", () => {
    expect(
      witnessArguments(
        { generics: [1, 1], requirements: [conforms(0, "M.P"), conforms(1, "M.Q")] },
        all,
      ),
    ).toEqual([
      ["type", 1, 0],
      ["table", 1],
      ["type", 0, 0],
      ["table", 0],
    ]);
  });

  test("a protocol without witness tables has none", () => {
    expect(
      witnessArguments(
        {
          generics: [1, 1],
          requirements: [conforms(0, "M.P"), conforms(1, "M.Marker"), conforms(1, "__C.NSCopying")],
        },
        (p) => p === "M.P",
      ),
    ).toEqual([
      ["type", 1, 0],
      ["type", 0, 0],
      ["table", 0],
    ]);
  });

  test("one that has to be a type of the protocol's is not passed as its own", () => {
    const same = {
      k: "same",
      type: { k: "param", depth: 1, index: 0 },
      to: { k: "member", base: { k: "param", depth: 0, index: 0 }, name: "A" },
    } as const;
    expect(() =>
      witnessArguments({ generics: [1, 1], requirements: [conforms(0, "M.P"), same] }, all),
    ).toThrow("another");
  });
});

describe("passedBefore", () => {
  test("is what takes a register before the hidden arguments", () => {
    expect(
      passedBefore(
        "swiftcc void (ptr noalias sret(%T1A) captures(none) %0, ptr %1, i64 %2, i1 %3, ptr %T, ptr %T.Hashable, ptr swiftself %4, ptr noalias swifterror %5)",
      ),
    ).toEqual([8, 8, 1]);
    // Several results are written through arguments like any other.
    expect(
      passedBefore("swiftcc { double, i64 } (ptr noalias %0, float %1, double %2, i32 %3, ptr %T)"),
    ).toEqual([8, "float", "double", 4]);
    expect(passedBefore("swiftcc void ()")).toEqual([]);
    expect(passedBefore("swifttailcc void (ptr swiftasync %0, i64 %1, ptr swiftself %2)")).toEqual([
      8,
    ]);
    expect(() => passedBefore("swiftcc void (<2 x float> %0, ptr %T)")).toThrow("passed as <2");
  });
});
