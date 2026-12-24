/**
 * Swift strings, and JavaScript's.
 *
 * Swift itself makes and reads them (`trampoline/bs_standard_library.swift`):
 * it has several representations, and which one a string has is its business.
 */
import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { nativeLibrary } from "../native-library";

const { symbols } = dlopen(nativeLibrary("libtrampoline.dylib"), {
  bs_string_size: { args: [], returns: FFIType.u64 },
  bs_string_init: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.void },
  bs_string_utf8_count: { args: [FFIType.ptr], returns: FFIType.u64 },
  bs_string_copy_utf8: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
});

const SIZE = Number(symbols.bs_string_size());
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The memory of a Swift `String`, which the caller owns. */
export function createSwiftString(text: string): Uint8Array {
  const utf8 = encoder.encode(text);
  const memory = new Uint8Array(new ArrayBuffer(SIZE));
  // There is no address for an empty array.
  symbols.bs_string_init(ptr(memory), utf8.length === 0 ? null : ptr(utf8), BigInt(utf8.length));
  return memory;
}

/** Read the Swift `String`, or `Character`, at an address. */
export function readSwiftString(address: bigint): string {
  const count = Number(symbols.bs_string_utf8_count(Number(address) as Pointer));
  if (count === 0) return "";
  const utf8 = new Uint8Array(count);
  symbols.bs_string_copy_utf8(Number(address) as Pointer, ptr(utf8));
  return decoder.decode(utf8);
}
