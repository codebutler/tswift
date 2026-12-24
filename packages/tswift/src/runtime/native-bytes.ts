import { read, toArrayBuffer, type Pointer } from "bun:ffi";

/**
 * A `Uint8Array` view over `size` bytes of native memory at `address`.
 *
 * Swift has genuinely zero-sized types — `EmptyView`, `Never`,
 * `EmptyModifier`, `EmptyMapContent`, and every struct with no stored
 * properties — and their value witness table reports `size == 0`. Such a
 * type is not an error case; it is an ordinary value whose representation
 * happens to occupy no bytes.
 *
 * `bun:ffi`'s `toArrayBuffer` rejects a zero length outright
 * ("length must be > 0"), so every call site that derives its length from a
 * VWT, a `SwiftValue`, or a parsed layout has to handle that. Bun 1.3
 * tolerated it; Bun 1.4 does not. Centralising the rule here keeps roughly
 * two hundred call sites from each having to remember it, and gives
 * zero-sized values the representation they should have had all along: an
 * empty view, over which `set` is a no-op and reads yield nothing.
 *
 * Call sites with a *constant* non-zero length may keep using
 * `toArrayBuffer` directly — the zero case cannot arise there.
 */
export function nativeBytes(address: bigint | number, size: number): Uint8Array {
  if (size < 0 || !Number.isInteger(size)) {
    throw new RangeError(`nativeBytes: size must be a non-negative integer, got ${size}`);
  }
  if (size === 0) return new Uint8Array(0);
  return new Uint8Array(toArrayBuffer(Number(address) as Pointer, 0, size));
}

/**
 * A `BigUint64Array` view over `words` 64-bit words of native memory at
 * `address`. Same zero-length rule as {@link nativeBytes}.
 */
export function nativeWords(address: bigint | number, words: number): BigUint64Array {
  const bytes = nativeBytes(address, words * 8);
  return new BigUint64Array(bytes.buffer, bytes.byteOffset, words);
}

/** The 64-bit word of native memory at `address`. */
export function nativeWord(address: bigint | number): bigint {
  return read.u64(Number(address) as Pointer, 0);
}

const held: unknown[] = [];

/** Keep memory that is used only by its address from being collected before
 *  this is reached. */
export function keepAlive(memory: unknown): void {
  held[0] = memory;
}
