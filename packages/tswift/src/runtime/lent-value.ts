/**
 * How a coroutine that yields once, a `_read` or a `_modify`, returns what it
 * lends: how to go on comes first, and then each part of the value, in
 * registers or as an address. If that is more than four registers, the last
 * ones are in memory, whose address is the fourth (`expandCoroutineResult`,
 * lib/IRGen/GenCall.cpp:820).
 */
import { ptr } from "bun:ffi";
import { type AggregateMember, storeRegisters } from "./aggregate-abi";
import { nativeBytes } from "./native-bytes";

const WORD = 8;
const REGISTERS = 4;

/** A part of the value that is lent by itself: a tuple's elements are. */
export interface LentPart {
  readonly offset: number;
  readonly size: number;
  /** Null for one that is lent by its address. */
  readonly registers: readonly AggregateMember[] | null;
}

/** One register, and what of the value it has. */
interface Component {
  readonly part: LentPart;
  /** Null for the part's address. */
  readonly member: AggregateMember | null;
  /** In the image, or in the memory for the last ones. */
  readonly at: number;
}

export class LentLayout {
  /** The registers, of an image with a word for each. */
  readonly registers: readonly AggregateMember[];
  /** A bit for each integer register that has an address. */
  readonly addresses: number;
  private readonly direct: readonly Component[];
  private readonly rest: readonly Component[];
  private readonly restSize: number;

  constructor(parts: readonly LentPart[]) {
    const all = parts.flatMap(
      (part): Omit<Component, "at">[] =>
        part.registers?.map((member) => ({ part, member })) ?? [{ part, member: null }],
    );
    const fits = all.length + 1 <= REGISTERS ? all.length : REGISTERS - 2;
    this.direct = all
      .slice(0, fits)
      .map((c, i) => ({ ...c, at: (i + 1) * WORD }));
    let end = 0;
    this.rest = all
      .slice(fits)
      .map((c) => {
        const size = c.member?.size ?? WORD;
        const at = Math.ceil(end / size) * size;
        end = at + size;
        return { ...c, at };
      });
    this.restSize = end;
    this.registers = [
      { offset: 0, size: WORD, isFloat: false },
      ...this.direct.map(({ member, at }) => ({
        offset: at,
        size: member?.size ?? WORD,
        isFloat: member?.isFloat ?? false,
      })),
      ...(this.rest.length > 0
        ? [{ offset: (REGISTERS - 1) * WORD, size: WORD, isFloat: false }]
        : []),
    ];
    const isAddress = [
      false,
      ...this.direct.flatMap(({ member }) => (member?.isFloat ? [] : [member === null])),
      ...(this.rest.length > 0 ? [true] : []),
    ];
    this.addresses = isAddress.reduce((bits, is, i) => (is ? bits | (1 << i) : bits), 0);
  }

  /** What to return for the value at an address. The first word is not 0. */
  write(value: bigint): { readonly bytes: Uint8Array; readonly rest: Uint8Array } {
    const bytes = new Uint8Array(new ArrayBuffer(REGISTERS * WORD));
    const rest = new Uint8Array(new ArrayBuffer(Math.max(this.restSize, 2 * WORD)));
    const put = (to: Uint8Array, { part, member, at }: Component): void => {
      const from = value + BigInt(part.offset);
      if (member === null) word(to, at, from);
      // A register may cover padding past the value's end.
      else
        to.set(
          nativeBytes(
            from + BigInt(member.offset),
            Math.min(member.size, part.size - member.offset),
          ),
          at,
        );
    };
    word(bytes, 0, 1n);
    for (const c of this.direct) put(bytes, c);
    for (const c of this.rest) put(rest, c);
    if (this.rest.length > 0) word(bytes, (REGISTERS - 1) * WORD, BigInt(ptr(rest)));
    return { bytes, rest };
  }

  /** Take what a coroutine returned: how to go on with it. The bytes of each
   *  part, or else its address, are given to `each`. */
  read(banks: Uint8Array, each: (part: LentPart, at: Uint8Array | bigint) => void): bigint {
    const bytes = new Uint8Array(new ArrayBuffer(REGISTERS * WORD));
    storeRegisters(banks, this.registers, bytes);
    const words = new BigUint64Array(bytes.buffer);
    const values = new Map<LentPart, Uint8Array>();
    const take = (from: Uint8Array, { part, member, at }: Component): void => {
      if (member === null) {
        each(part, new DataView(from.buffer, from.byteOffset).getBigUint64(at, true));
        return;
      }
      let value = values.get(part);
      if (!value)
        values.set(part, (value = new Uint8Array(new ArrayBuffer(Math.max(part.size, 2 * WORD)))));
      value.set(
        from.subarray(at, at + Math.min(member.size, part.size - member.offset)),
        member.offset,
      );
    };
    for (const c of this.direct) take(bytes, c);
    if (this.rest.length > 0)
      for (const c of this.rest) take(nativeBytes(words[REGISTERS - 1]!, this.restSize), c);
    for (const [part, value] of values) each(part, value);
    return words[0]!;
  }
}

function word(to: Uint8Array, at: number, value: bigint): void {
  new DataView(to.buffer, to.byteOffset).setBigUint64(at, value, true);
}
