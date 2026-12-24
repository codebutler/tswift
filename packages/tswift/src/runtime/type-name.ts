import { toArrayBuffer, type Pointer } from "bun:ffi";
import type { SwiftRuntime } from ".";
import { Arguments, callSwift } from "./swift-call";

/** What Swift calls a type, `Array<Int>`, or with `qualified`, `Swift.Array<Swift.Int>`. */
export function swiftTypeName(rt: SwiftRuntime, metadata: bigint, qualified = false): string {
  // `swift_getTypeName(metadata, qualified)` returns an address and a length
  // (include/swift/Runtime/HeapObject.h, `TypeNamePair`).
  const { banks } = callSwift(
    { function: rt.dl.resolveOrThrow(rt.swiftCore, "swift_getTypeName") },
    new Arguments()
      .word(metadata)
      .word(qualified ? 1n : 0n),
  );
  const [address, length] = new BigUint64Array(banks.buffer, banks.byteOffset, 2);
  return new TextDecoder().decode(toArrayBuffer(Number(address) as Pointer, 0, Number(length)));
}
