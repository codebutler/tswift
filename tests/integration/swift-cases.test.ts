/** Which case an enum has and what it carries, which error was thrown, and
 *  `instanceof` for every kind of Swift type. */
import { describe, expect, test } from "bun:test";
import { Data, URL } from "tswift/Foundation";
import * as Swift from "tswift/Swift";
import { caseOf, SwiftError } from "tswift";
import { Color, Text, type View } from "tswift/SwiftUI";
import * as SwiftUI from "tswift/SwiftUI";
import { isSwiftValueHolder } from "tswift/internal/value";
import { laterPair, Pair } from "../fixtures/generated/testtypederrors";
import {
  Counted,
  givingStub,
  grownTree,
  leaves,
  liveCounted,
  losing,
  Lost,
  outcome,
  Parcel,
  Several,
  several,
  Tree,
} from "../fixtures/generated/testtypes";

function thrownBy(run: () => unknown): SwiftError {
  try {
    run();
  } catch (e) {
    if (e instanceof SwiftError) return e;
    throw e;
  }
  throw new Error("nothing was thrown");
}

function listed<T>(array: Swift.Array<T>): T[] {
  const out: T[] = [];
  array.forEach((element) => {
    out.push(element);
  });
  return out;
}

/** What is alive once everything unused is gone. */
async function settled(): Promise<number | bigint> {
  for (let i = 0; i < 3; i++) {
    await Bun.sleep(1);
    Bun.gc(true);
  }
  await Bun.sleep(1);
  return liveCounted();
}

describe("caseOf", () => {
  test("a case without values, with one, and with several", () => {
    expect(caseOf(Parcel.nothing)).toEqual({ name: "nothing", value: undefined });
    expect(caseOf(Parcel.note("hi"))).toEqual({ name: "note", value: "hi" });
    expect(caseOf(Parcel.pair(3, 4))).toEqual({ name: "pair", value: [3, 4] });
  });

  test("TypeScript knows what each carries", () => {
    const told = (parcel: Parcel): string => {
      const its = caseOf(parcel);
      switch (its.name) {
        case "nothing":
          return its.value === undefined ? "nothing" : "something";
        case "note":
          return its.value.toUpperCase();
        case "pair":
          return String(Number(its.value[0]) + Number(its.value[1]));
        case "held":
          return `held ${its.value.n}`;
      }
    };
    expect(
      [Parcel.nothing, Parcel.note("hi"), Parcel.pair(3, 4), Parcel.held(Counted(5))].map(told),
    ).toEqual(["nothing", "HI", "7", "held 5"]);
  });

  test("one of a generic type, Apple's or not", () => {
    const many = caseOf(several([1.5, 2.5]));
    expect(many.name === "many" ? listed(many.value) : null).toEqual([1.5, 2.5]);
    const one = caseOf(several(["x"]));
    expect(one.name === "one" ? one.value : null).toBe("x");
    expect(caseOf(outcome(4))).toEqual({ name: "success", value: "4" });
    const failed = caseOf(outcome(-7));
    expect(failed.name).toBe("failure");
    expect(failed.value instanceof Lost ? caseOf(failed.value) : null).toEqual({
      name: "after",
      value: 7,
    });
  });

  test("an indirect case, taken apart and made", () => {
    const tree = caseOf(grownTree(1));
    if (tree.name !== "fork") throw new Error(tree.name);
    const right = caseOf(tree.value[1]);
    if (right.name !== "fork") throw new Error(right.name);
    expect(caseOf(right.value[1])).toEqual({ name: "named", value: "abc" });
    expect(listed(leaves(tree.value[1]))).toEqual([2, 3]);
    expect(
      listed(
        leaves(
          Tree.fork(
            Tree.leaf(Counted(8)),
            Tree.fork(Tree.named({ label: "four" }), Tree.leaf(Counted(9))),
          ),
        ),
      ),
    ).toEqual([8, 4, 9]);
  });

  test("the value stays whole, and nothing is kept or let go twice", async () => {
    const before = await settled();
    (() => {
      const [parcel, made] = [
        Parcel.held(Counted(5)),
        Tree.fork(Tree.leaf(Counted(1)), Tree.leaf(Counted(2))),
      ];
      for (let i = 0; i < 50; i++) {
        for (const value of [parcel]) expect(caseOf(value).name).toBe("held");
        const its = caseOf(made);
        if (its.name === "fork") expect(listed(leaves(its.value[1]))).toEqual([2]);
      }
      expect(listed(leaves(made))).toEqual([1, 2]);
    })();
    expect(await settled()).toBe(before);
  });

  test("what is no enum, or cannot be copied, says so", () => {
    // @ts-expect-error: a struct has no cases
    expect(() => caseOf(Text("x"))).toThrow("Text is not an enum");
    // @ts-expect-error: nor has a string
    expect(() => caseOf("x")).toThrow("not an enum");
    let said = "";
    givingStub((stub) => {
      try {
        caseOf(stub);
      } catch (e) {
        said = String(e);
      }
      return 1;
    });
    expect(said).toContain("Stub cannot be copied");
  });
});

describe("the error that was thrown", () => {
  test("is Swift's own value", () => {
    const { error } = thrownBy(() => losing(0));
    expect(error).toBeInstanceOf(Lost);
    if (!(error instanceof Lost)) throw new Error("not Lost");
    expect(caseOf(error)).toEqual({ name: "signal", value: undefined });
    const other = thrownBy(() => losing(6)).error;
    const its = other instanceof Lost ? caseOf(other) : null;
    expect(its?.name === "at" ? its.value.n : null).toBe(6);
  });

  test("of an async function that says which, and of Foundation's", async () => {
    const pair = await laterPair(-5n).then(
      () => null,
      (e: unknown) => e,
    );
    expect(pair instanceof SwiftError && pair.error instanceof Pair).toBe(true);
    const missing = thrownBy(() =>
      Data({ contentsOf: URL({ fileURLWithPath: "/nowhere/at/all" }) }),
    );
    expect(missing.message).toContain("no such file");
    expect(isSwiftValueHolder(missing.error)).toBe(true);
  });

  test("can be read again, and is let go", async () => {
    const before = await settled();
    (() => {
      for (let i = 0; i < 20; i++) {
        const e = thrownBy(() => losing(6));
        expect(e.error).toBe(e.error);
      }
    })();
    expect(await settled()).toBe(before);
  });
});

describe("instanceof", () => {
  test("a struct, an enum and a protocol", () => {
    const [text, red]: unknown[] = [Text("x"), Color.red];
    expect([
      text instanceof Text,
      red instanceof Text,
      red instanceof Color,
      Parcel.nothing instanceof Parcel,
      text instanceof Parcel,
    ]).toEqual([true, false, true, true, false]);
    expect([text instanceof SwiftUI.View, Parcel.nothing instanceof SwiftUI.View]).toEqual([
      true,
      false,
    ]);
    if (!(text instanceof Text)) throw new Error();
    const view: View = text.bold();
    expect(view instanceof SwiftUI.View).toBe(true);
  });

  test("a generic type is whatever its arguments are", () => {
    const some: unknown = several([1.5]);
    expect([some instanceof Several, some instanceof Swift.Result]).toEqual([true, false]);
  });

  test("what is not Swift's is of none", () => {
    for (const value of ["x", 1, null, undefined, {}, []])
      expect((value as unknown) instanceof Text).toBe(false);
  });
});
