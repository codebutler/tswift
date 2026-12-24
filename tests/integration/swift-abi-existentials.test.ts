/**
 * Values of a protocol's type, against `tests/fixtures/test-existential.swift`.
 *
 * A value of three words or fewer is inside the container, a larger one in a
 * box, and so is a small one that cannot be moved by copying its bytes.
 */
import { describe, expect, test } from "bun:test";
import * as E from "../fixtures/generated/testexistential";

describe("any P", () => {
  // First, while nothing else has made one of these.
  test("what is in a box is released once, and only when nothing has it", async () => {
    const before = Number(E.countedDeinits());
    const made = 200;
    (() => {
      for (let i = 0; i < made; i++) expect(E.callProbe(E.makeProbeStrongRefFour(1n))).toBe(6);
    })();
    const deadline = Date.now() + 5000;
    while (Number(E.countedDeinits()) - before < made * 0.9 && Date.now() < deadline) {
      Bun.gc(true);
      await Bun.sleep(1);
    }
    const released = Number(E.countedDeinits()) - before;
    expect(released).toBeGreaterThanOrEqual(made * 0.9);
    expect(released).toBeLessThanOrEqual(made);
  });

  test("as an argument: inside the container, in a box, and in one though it is small", () => {
    expect(E.callProbe(E.makeThreeWordsTrivial(1n))).toBe(6);
    expect(E.callProbe(E.makeFourWordsTrivial(1n))).toBe(10);
    expect(E.callProbe(E.makeSmallNotBitwiseTakable(7n))).toBe(7);
    E.releaseKeepAlive();
  });

  test("as a result, it is what it holds, and goes back in", () => {
    expect(E.callProbe(E.makeProbeThreeWords(1n))).toBe(6);
    expect(E.callProbe(E.makeProbeFourWords(1n))).toBe(10);
    expect(E.callProbe(E.makeProbeSendable(1n))).toBe(6);
    expect(E.makeProbeFourWords(1n)).toMatchObject({ a: 1, d: 4 });
  });

  test("to a method, and to an initializer, which keeps it", () => {
    expect(
      E.ProbeCaller({ bias: 100n })
        .call(E.makeFourWordsTrivial(1n)),
    ).toBe(110);
    const holder = E.Holder(E.makeStrongRefFour(1n));
    Bun.gc(true);
    expect(holder.probe()).toBe(6);
  });

  test("of two protocols, whichever order they are written in", () => {
    expect(E.callComposed(E.makeComposedValue(4n))).toBe(5040);
    expect(E.callComposed(E.makeComposed(4n))).toBe(5040);
    expect(
      E.ComposedCaller({ bias: 1n })
        .call(E.makeComposed(4n)),
    ).toBe(5041);
  });

  test("a value without the protocol is refused", () => {
    expect(() => E.callComposed(E.makeThreeWordsTrivial(1n) as unknown as E.Composed)).toThrow(
      TypeError,
    );
  });

  test("of a protocol for classes, an error, and Any", () => {
    expect(
      E.makeClassBound(3n)
        .cb(),
    ).toBe(3);
    expect(E.makeError(5n)).toMatchObject({ code: 5 });
    expect(E.makeAnyInt(5n)).toBe(5);
    expect(E.unwrapAnyInt(5n)).toBe(5);
    expect(E.unwrapAnyInt("five")).toBe(-1);
    expect(E.unwrapAnyFourWords(E.makeFourWordsTrivial(1n))).toBe(10);
  });

  test("Hashable, of a value TypeScript has for it", () => {
    expect<unknown>(E.makeHashableInt()).toBe(42);
    expect<unknown>(E.makeHashableString()).toBe("hi");
    expect(E.anyHashableEquals("a", "a")).toBe(true);
    expect(E.anyHashableEquals("a", 1n)).toBe(false);
  });
});
