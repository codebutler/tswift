/** How a coroutine returns what it lends. The layouts are what the compiler
 *  makes of `@_borrowed` properties of these types (`swiftc -emit-ir`). */
import { ptr } from "bun:ffi";
import { describe, expect, test } from "bun:test";
import { LentLayout, type LentPart } from "tswift/internal/runtime/lent-value";
import { nativeWords } from "tswift/internal/runtime/native-bytes";

const word = (offset: number, isFloat = false) => ({ offset, size: 8, isFloat });
const part = (
  offset: number,
  registers: LentPart["registers"],
  size = (registers?.length ?? 1) * 8,
): LentPart => ({ offset, size, registers });

/** What a call would leave in the registers: `[x0…x3][d0…d3]`. */
function returned(layout: LentLayout, bytes: Uint8Array): Uint8Array {
  const banks = new Uint8Array(64);
  let [integers, floats] = [0, 0];
  for (const r of layout.registers)
    banks.set(
      bytes.subarray(r.offset, r.offset + r.size),
      r.isFloat ? 32 + floats++ * 8 : integers++ * 8,
    );
  return banks;
}

function roundTrip(
  parts: readonly LentPart[],
  words: readonly bigint[],
): { readonly layout: LentLayout; readonly seen: Map<number, bigint | bigint[]> } {
  const layout = new LentLayout(parts);
  const value = BigUint64Array.from(words);
  const image = layout.write(BigInt(ptr(value)));
  const seen = new Map<number, bigint | bigint[]>();
  const resume = layout.read(returned(layout, image.bytes), ({ offset }, at) => {
    seen.set(
      offset,
      typeof at === "bigint"
        ? at - BigInt(ptr(value))
        : [...new BigUint64Array(at.slice(0, Math.ceil(at.length / 8) * 8).buffer)],
    );
  });
  expect(resume).toBe(1n);
  expect([...nativeWords(BigInt(ptr(value)), words.length)]).toEqual([...words]);
  return { layout, seen };
}

describe("a lent value", () => {
  test("is in the registers after the one that says how to go on", () => {
    const { layout, seen } = roundTrip([part(0, [word(0), word(8)])], [5n, 6n]);
    expect(layout.registers).toEqual([word(0), word(8), word(16)]);
    expect([layout.addresses, seen.get(0)]).toEqual([0, [5n, 6n]]);
  });

  test("goes by address if it has to", () => {
    const { layout, seen } = roundTrip([part(0, null, 40)], [1n, 2n, 3n, 4n, 5n]);
    expect([layout.registers.length, layout.addresses, seen.get(0)]).toEqual([2, 0b10, 0n]);
  });

  test("has its last words in memory if there are more than four with the first", () => {
    const parts = [
      part(0, [word(0)]),
      part(8, [word(0)]),
      part(16, [word(0)]),
      part(24, [word(0)]),
    ];
    const { layout, seen } = roundTrip(parts, [1n, 2n, 3n, 4n]);
    // The fourth has the address of the last two.
    expect([layout.registers.length, layout.addresses]).toEqual([4, 0b1000]);
    expect([...seen.entries()]).toEqual([
      [0, [1n, 0n]],
      [8, [2n, 0n]],
      [16, [3n, 0n]],
      [24, [4n, 0n]],
    ]);
  });

  test("counts floats among the four, though they have registers of their own", () => {
    const parts = [
      part(0, [word(0, true)]),
      part(8, [word(0, true)]),
      part(16, null, 8),
      part(24, [word(0, true)]),
    ];
    const { layout, seen } = roundTrip(parts, [7n, 8n, 9n, 10n]);
    // The address is in the second integer register: two are in floats'.
    expect([layout.registers.map((r) => r.isFloat), layout.addresses]).toEqual([
      [false, true, true, false],
      0b10,
    ]);
    expect([seen.get(0), seen.get(8), seen.get(16), seen.get(24)]).toEqual([
      [7n, 0n],
      [8n, 0n],
      16n,
      [10n, 0n],
    ]);
  });
});
