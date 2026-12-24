/** `throws(E)`: a function that says which error it throws. The error is not an
 *  object then but the value itself, in registers or where the caller says. */
import { describe, expect, spyOn, test } from "bun:test";
import * as Swift from "tswift/Swift";
import { SwiftError } from "tswift";
import {
  anySource,
  given,
  hidden,
  large,
  laterGiven,
  laterHidden,
  laterPair,
  pair,
  pairOnly,
  pairOrAny,
  pairOrMany,
  real,
  Small,
  small,
  toldHidden,
  toldHiddenLater,
  toldPair,
  toldPairLater,
  toldPairOrMany,
  tried,
  triedLater,
} from "../fixtures/generated/testtypederrors";

function thrownBy(run: () => unknown): SwiftError {
  try {
    run();
  } catch (e) {
    if (e instanceof SwiftError) return e;
    throw e;
  }
  throw new Error("nothing was thrown");
}
/** What Swift finds in a `Pair` that was thrown. */
const inPair = (run: () => unknown): string => {
  const error = thrownBy(run);
  return toldPair(() => {
    throw error;
  });
};

describe("a function that throws one type", () => {
  test("returns as others do", async () => {
    expect([small(1n), real(2n), large(3n), hidden(4n), given(Small.a, 5n)]).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(pair(5n)).toEqual([2.5, 5]);
    expect(pairOnly(1n)).toBeUndefined();
    expect(pairOrMany(5n)).toEqual([5, 1, 2, 3, 4]);
    expect(pairOrAny("any", 1n)).toBe("any");
    expect(
      await Promise.all([laterPair(1n), laterHidden(2n), laterGiven(Small.a, "x", 3n)]),
    ).toEqual([1, "2", "x"]);
  });

  test("throws it, however it travels", async () => {
    for (const [name, run] of Object.entries({
      Small: () => small(-1n),
      Pair: () => pair(-1n),
      Real: () => real(-1n),
      Large: () => large(-1n),
      Hidden: () => hidden(-1n),
    })) {
      expect(thrownBy(run).message).toContain(`testtypederrors.${name}`);
    }
    expect(thrownBy(() => given(Small.b, -1n)).message).toContain("testtypederrors.Small error 1");
    await expect(laterPair(-1n)).rejects.toThrow("testtypederrors.Pair");
    await expect(laterHidden(-1n)).rejects.toThrow("testtypederrors.Hidden");
    await expect(laterGiven(Small.b, "x", -1n)).rejects.toThrow("testtypederrors.Small error 1");
  });

  test("with what is in it", async () => {
    expect([
      inPair(() => pair(-1n)),
      inPair(() => pairOnly(-2n)),
      inPair(() => pairOrMany(-3n)),
      inPair(() => pairOrAny("a", -4n)),
    ]).toEqual(["3 -1", "3 -2", "3 -3", "3 -4"]);
    const later = await laterPair(-5n).catch((e: unknown) => e);
    expect(
      toldPair(() => {
        throw later;
      }),
    ).toBe("3 -5");
  });

  test("a protocol's requirement", async () => {
    const source = anySource();
    expect(source.take(4n)).toBe(8);
    expect(inPair(() => source.take(-4n))).toBe("9 -4");
    expect(await source.takeLater("x", false)).toBe("x");
    await expect(source.takeLater("x", true)).rejects.toThrow("testtypederrors.Pair");
  });
});

describe("a closure that throws one type", () => {
  const aPair = thrownBy(() => pair(-1n));
  const aHidden = thrownBy(() => hidden(-6n));

  test("returns, or throws it", async () => {
    expect([toldPair(() => 1n), toldPairOrMany((x) => `got ${x}`), toldHidden((x) => x)]).toEqual([
      "1",
      "got 5",
      "5",
    ]);
    expect([
      toldPair(() => {
        throw aPair;
      }),
      toldPairOrMany(() => {
        throw aPair;
      }),
      toldHidden(() => {
        throw aHidden;
      }),
    ]).toEqual(["3 -1", "3 -1", "hidden -6"]);
    expect(await Promise.all([toldPairLater((x) => x), toldHiddenLater(async (x) => x)])).toEqual([
      "5",
      "5",
    ]);
    expect(
      await Promise.all([
        toldPairLater(async () => {
          throw aPair;
        }),
        toldHiddenLater(() => {
          throw aHidden;
        }),
      ]),
    ).toEqual(["3 -1", "hidden -6"]);
  });

  test("cannot throw another: that is printed, and Swift gets zeros", async () => {
    const printed = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        toldPair(() => {
          throw aHidden;
        }),
      ).toBe("0");
      expect(
        toldHidden(() => {
          throw new RangeError("too far");
        }),
      ).toBe("0");
      expect(
        await toldPairLater(async () => {
          throw new RangeError("too far");
        }),
      ).toBe("0");
      expect(printed).toHaveBeenCalledTimes(3);
    } finally {
      printed.mockRestore();
    }
  });

  test("of any type: what TypeScript throws comes back", async () => {
    expect([tried((x) => x), await triedLater(async (x) => x)]).toEqual([21, 21]);
    expect(() =>
      tried(() => {
        throw new RangeError("too far");
      }),
    ).toThrow("too far");
    await expect(
      triedLater(async () => {
        throw new RangeError("too far");
      }),
    ).rejects.toThrow("too far");
    expect(
      inPair(() =>
        tried(() => {
          throw aPair;
        }),
      ),
    ).toBe("3 -1");
    expect(() =>
      tried(() => {
        throw Small.b;
      }),
    ).toThrow("testtypederrors.Small error 1");
  });
});

describe("of Apple's functions", () => {
  test("those that take a closure", async () => {
    expect(Swift.withExtendedLifetime(1n, () => 7n)).toBe(7n);
    expect(() =>
      Swift.withExtendedLifetime(1n, () => {
        throw new RangeError("too far");
      }),
    ).toThrow("too far");
    expect(
      await Swift.withTaskCancellationHandler({
        operation: async () => "done",
        onCancel: () => {},
      }),
    ).toBe("done");
  });

  test("a continuation", async () => {
    const run = (body: (c: Swift.Continuation) => void): Promise<string> =>
      Swift.withContinuation({ of: Swift.String, throwing: Small }, body);
    expect(
      await run((c) => {
        c.resume({ returning: "now" });
      }),
    ).toBe("now");
    await expect(
      run((c) => {
        c.resume({ throwing: Small.b });
      }),
    ).rejects.toThrow("testtypederrors.Small error 1");
  });
});
