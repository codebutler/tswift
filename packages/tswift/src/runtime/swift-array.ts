/** Swift arrays (`trampoline/bs_standard_library.swift`). */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { nativeLibrary } from "../native-library";

const { symbols } = dlopen(nativeLibrary("libtrampoline.dylib"), {
  bs_array_init: {
    args: [FFIType.ptr, FFIType.u64, FFIType.u64, FFIType.u64],
    returns: FFIType.void,
  },
});

/** The memory of an `Array`, which the caller owns, of the `count` values of
 *  type `element` that are one after another at `address`. They are moved. */
export function createSwiftArray(element: bigint, address: bigint, count: number): Uint8Array {
  const memory = new Uint8Array(new ArrayBuffer(8));
  symbols.bs_array_init(ptr(memory), element, address, BigInt(count));
  return memory;
}
