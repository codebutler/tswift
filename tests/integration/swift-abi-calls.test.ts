/**
 * What Swift's calling convention does with each kind of argument and result,
 * against functions the Swift compiler built (`tests/fixtures/test-types.swift`).
 *
 * Arguments are weighted, so one that is dropped, moved or cut short makes a
 * different number and not a crash. The types are `@frozen`, or they would all
 * go by address.
 */
import { describe, expect, test } from "bun:test";
import { toSwiftValue } from "tswift/internal/value";
import * as T from "../fixtures/generated/testtypes";

const TEN = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 1n] as const;

describe("arguments", () => {
  test("more integers than registers go on the stack", () => {
    expect(T.tenInts(...TEN)).toBe(1_987_654_321);
    expect(T.makeFourFrom12(1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n, 11n, 12n)).toMatchObject({
      a: 9,
      b: 10,
      c: 11,
      d: 12,
    });
    expect(T.makeFiveFrom10(1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n)).toMatchObject({
      a: 6,
      b: 7,
      c: 8,
      d: 9,
      e: 10,
    });
    expect(
      T.sumEighteen(
        1n,
        2n,
        3n,
        4n,
        5n,
        6n,
        7n,
        8n,
        9n,
        10n,
        11n,
        12n,
        13n,
        14n,
        15n,
        16n,
        17n,
        18n,
      ),
    ).toMatchObject({ a: 1, b: 2, c: 17, d: 18 });
  });

  test("more floats than registers go on the stack", () => {
    expect(T.tenDoubles(1, 2, 3, 4, 5, 6, 7, 8, 9, 1)).toBe(1_987_654_321);
  });

  test("the two kinds of registers fill each at its own pace", () => {
    expect(
      T.mixedOverflow(1n, 1, 2n, 2, 3n, 3, 4n, 4, 5n, 5, 6n, 6, 7n, 7, 8n, 8, 9n, 9, 10n, 10),
    ).toBe(385 * 1000 + 385);
  });

  test("narrow integers are extended, with their sign", () => {
    expect(T.narrowMix(1n, 2n, 3n, 4n, 5n, 6n)).toBe(654_321);
    expect(T.narrowMix(-1n, 0n, 0n, 0n, 0n, 0n)).toBe(-1);
    expect(T.narrowMix(0n, 0n, -3n, 0n, 0n, 0n)).toBe(-300);
  });

  test("a string arrives whole, small and large", () => {
    for (const text of ["", "a", "fifteen bytes!!", "sixteen bytes!!!", "é", "x".repeat(1000)]) {
      expect(T.stringByteCount(text)).toBe(Buffer.byteLength(text));
      expect(T.joinStrings(text, "!")).toBe(`${text}!`);
    }
    expect(T.describeMixed("n", 3n, 1.5)).toBe("n:3:1.5");
  });

  test("a struct goes in registers up to four words, and by address after that", () => {
    expect(T.takeSmall(T.SmallStruct({ a: 1n, b: 2n }))).toBe(3);
    expect(T.takeFour(T.FourWord({ a: 1n, b: 2n, c: 3n, d: 4n }))).toBe(5);
    expect(T.takeFive(T.FiveWord({ a: 1n, b: 2n, c: 3n, d: 4n, e: 5n }))).toBe(6);
    expect(T.takeBig(T.BigStruct({ a: 1n, b: 2n, c: 3n, d: 4n, e: 5n, f: 6n, g: 7n, h: 8n }))).toBe(
      9,
    );
  });

  test("an argument is checked before the call", () => {
    expect(() => T.takeFour(T.SmallStruct({ a: 1n, b: 2n }) as unknown as T.FourWord)).toThrow(
      TypeError,
    );
    expect(() => (T.add as (...args: unknown[]) => unknown)(1n)).toThrow(TypeError);
    expect(() => (T.add as (...args: unknown[]) => unknown)(1n, "2")).toThrow(TypeError);
  });
});

describe("results", () => {
  test("numbers, booleans and nothing", () => {
    expect(T.add(40n, 2n)).toBe(42);
    expect(T.add(-3n, -4n)).toBe(-7);
    expect(T.identity(2n ** 62n)).toBe(2n ** 62n);
    expect(T.multiply(1.5, 4)).toBe(6);
    expect(T.addFloat(1.5, 0.25)).toBe(1.75);
    expect(T.negate(true)).toBe(false);
    expect(T.doNothing()).toBeUndefined();
  });

  test("a struct comes back in registers up to four words, and in memory after that", () => {
    expect(T.bumpFour(T.makeFour(1n, 2n, 3n, 4n))).toMatchObject({ a: 2, b: 3, c: 4, d: 5 });
    expect(T.bumpFive(T.makeFive(1n, 2n, 3n, 4n, 5n))).toMatchObject({
      a: 2,
      b: 3,
      c: 4,
      d: 5,
      e: 6,
    });
    expect(T.scaleFour(T.makeFour(1n, 2n, 3n, 4n), 2.5)).toMatchObject({ a: 2, b: 5, c: 7, d: 10 });
    expect(T.scaleFive(T.makeFive(2n, 4n, 6n, 8n, 10n), 1.5)).toMatchObject({
      a: 3,
      b: 6,
      c: 9,
      d: 12,
      e: 15,
    });
  });

  test("a tuple comes back element by element, however many there are", () => {
    expect(T.pairInts()).toEqual([0x1111, 0x2222]);
    expect(T.fiveInts()).toEqual([0x1111, 0x2222, 0x3333, 0x4444, 0x5555]);
    expect(T.nineInts()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(T.fourDoubles()).toEqual([1.5, 2.5, 3.5, 4.5]);
    expect(T.fiveDoubles()).toEqual([1.5, 2.5, 3.5, 4.5, 5.5]);
    expect(T.makeTriple(1n, 2.5, 3n)).toEqual([1, 2.5, 3]);
    expect(T.tripleMiddle([1n, 2.5, 3n])).toBe(2.5);
    expect(T.pairSum([40n, 2n])).toBe(42);
  });

  test("an object is one word, and the same one", () => {
    const tally = T.makeTally(5n);
    expect(T.readTally(tally)).toBe(5);
    tally.value = 9n;
    expect(T.readTally(tally)).toBe(9);
    expect(T.bumpTally(tally).value).toBe(10);
  });

  test("an enum", () => {
    expect(T.directionRaw(T.Direction.south)).toBe(2);
    expect(T.directionRaw(T.makeDirection(3n))).toBe(3);
  });

  test("an enum whose cases carry values", () => {
    const text = "a string long enough to need storage of its own";
    const note = T.Parcel.note(text);
    Bun.gc(true);
    expect([T.Parcel.nothing, note, T.Parcel.pair(20n, 22n)].map((p) => T.describe(p))).toEqual([
      "nothing",
      `note ${text}`,
      "pair 20 22",
    ]);
  });

  test("an enum keeps the object it is given", () => {
    const before = T.liveCounted() as number;
    const counted = T.Counted(7n);
    const held = T.Parcel.held(counted);
    toSwiftValue(counted).destroy();
    expect([T.liveCounted(), T.describe(held)]).toEqual([before + 1, "held 7"]);
    toSwiftValue(held).destroy();
    expect(T.liveCounted()).toBe(before);
  });
});

/** Built by one function and read by another: a result and an argument are
 *  lowered by different code. What the compiler does with each is beside it in
 *  the fixture. */
describe("structs of integers and floats", () => {
  test.each([
    ["an integer and a double", () => T.mixed2Double(T.makeMixed2(3n, 1.5)), 1.5],
    ["a float and an integer", () => T.sumFloatInt(T.makeFloatInt(-0.25, -7n)), -7.25],
    [
      "an integer and a float, in the last four bytes",
      () => T.sumIntFloat(T.makeIntFloat(3n, 1.5)),
      4.5,
    ],
    [
      "two integers sharing a word",
      () => T.sumTwoInt32Double(T.makeTwoInt32Double(-4n, 5n, 0.5)),
      -349.5,
    ],
    [
      "integers after a float, which share with each other only",
      () => T.sumFloatInt16s(T.makeFloatInt16s(0.5, 4n, 5n)),
      450.5,
    ],
    ["an optional that is there", () => T.sumOptIntDouble(T.makeOptIntDouble(true, 7n, 0.5)), 7.5],
    [
      "an optional that is not",
      () => T.sumOptIntDouble(T.makeOptIntDouble(false, 7n, 0.5)),
      -999.5,
    ],
    [
      "five floats, which are few bytes and too many registers",
      () => T.sumFiveFloats(T.makeFiveFloats(1)),
      15,
    ],
    ["a tuple", () => T.sumFloatIntTuple(T.makeFloatIntTuple(1.5, 3n)), 4.5],
    ["structs of one double each", () => T.cgFloatPairSum(T.makeCGFloatPair(1.5, 2.5)), 4],
    [
      "structs of structs of doubles",
      () => T.cgFloatQuadSum(T.makeCGFloatQuad(1, 20, 300, 4000)),
      4321,
    ],
  ])("%s", (_, call, expected) => {
    expect(call()).toBe(expected);
  });
});

describe("functions that throw", () => {
  test("give their result when they do not", () => {
    expect(T.throwingDivide(10n, 2n)).toBe(5);
    expect(T.divideThrowing(9, 2)).toBe(4);
    expect(T.throwingSum8(1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n)).toBe(36);
    expect(T.throwingString(false)).toBe(
      "a throwing function's string result, long enough to be bridged",
    );
    expect(T.throwingFour(false, 1n)).toMatchObject({ a: 1, b: 2, c: 3, d: 4 });
    expect(T.throwingMixed2(false, 3n, 1.5)).toMatchObject({ n: 3, d: 1.5 });
    expect(T.throwingSix(false, 10n)).toMatchObject({ a: 10, f: 15 });
  });

  test("throw what Swift does, whatever the result would have been", () => {
    const calls = [
      () => T.throwingDivide(1n, 0n),
      () => T.divideThrowing(1, 0),
      () => T.alwaysThrows(),
      () => T.throwingSum8(-1n, 0n, 0n, 0n, 0n, 0n, 0n, 0n),
      () => T.throwingString(true),
      () => T.throwingFour(true, 1n),
      () => T.throwingMixed2(true, 1n, 1),
      () => T.throwingSix(true, 1n),
    ];
    for (const call of calls) expect(call).toThrow();
    // One that threw leaves nothing for the next.
    expect(T.neverThrows(21n)).toBe(42);
  });
});

describe("a closure given a value to keep", () => {
  test("lets go of it", () => {
    const before = T.liveCounted();
    expect(
      T.givingCounted(7n, (counted) => {
        expect(T.liveCounted()).toBe(Number(before) + 1);
        const { n } = counted;
        toSwiftValue(counted).destroy();
        return n;
      }),
    ).toBe(7);
    expect(T.liveCounted()).toBe(before);
  });

  test("can use up one that cannot be copied", () => {
    expect(T.givingTicket(7n, (ticket) => ticket.use())).toBe(8);
    expect(() => T.lendingTicket(7n, () => 0n)).toThrow("Ticket, which cannot be copied");
  });
});

describe("under the garbage collector", () => {
  test("values keep what they hold, and calls keep their arguments", () => {
    const text = "long enough to be on the heap, ";
    const held = Array.from({ length: 50 }, (_, i) => T.makeTally(BigInt(i)));
    for (let i = 0; i < 200; i++) {
      expect(T.joinStrings(text, String(i))).toBe(text + i);
      expect(T.bumpFive(T.makeFive(BigInt(i), 0n, 0n, 0n, 1n)).a).toBe(i + 1);
      if (i % 20 === 0) Bun.gc(true);
    }
    expect(held.map((t) => T.readTally(t))).toEqual(held.map((_, i) => i));
  });
});
