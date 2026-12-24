/**
 * The type that stands for a protocol's associated type.
 *
 * `swift_getAssociatedTypeWitness` (stdlib/public/runtime/Metadata.cpp) wants
 * the requirement by its address in the protocol's descriptor
 * (`TargetProtocolDescriptor`, include/swift/ABI/Metadata.h):
 *
 *   +12 NumRequirementsInSignature, +16 NumRequirements,
 *   +20 AssociatedTypeNames: one C string, the names separated by spaces
 *   +24 the signature's requirements, 12 bytes each
 *       then the protocol's, 8 bytes each: flags, default implementation
 *
 * The names are in the order of the requirements that are associated types.
 */
import { CString, type Pointer } from "bun:ffi";
import type { SwiftRuntime } from ".";
import { nativeBytes } from "./native-bytes";

const HEADER_SIZE = 24;
const SIGNATURE_REQUIREMENT_SIZE = 12;
const REQUIREMENT_SIZE = 8;
/** `ProtocolRequirementFlags::Kind` (ABI/MetadataValues.h). */
const KIND_MASK = 0x0f;
const ASSOCIATED_TYPE = 7;

/** The address of a requirement, and of where a witness table counts from: one
 *  before the first (`WitnessTableFirstRequirementOffset`). */
function requirement(
  protocol: bigint,
  name: string,
): { readonly base: bigint; readonly address: bigint } | null {
  const bytes = nativeBytes(protocol, HEADER_SIZE);
  const header = new DataView(bytes.buffer, bytes.byteOffset, HEADER_SIZE);
  const count = header.getUint32(16, true);
  const offset = header.getInt32(20, true);
  if (offset === 0) return null;
  const names = new CString(Number(protocol + 20n + BigInt(offset)) as Pointer)
    .toString()
    .split(" ");
  const first =
    protocol + BigInt(HEADER_SIZE + header.getUint32(12, true) * SIGNATURE_REQUIREMENT_SIZE);
  for (let i = 0, seen = 0; i < count; i++) {
    const address = first + BigInt(i * REQUIREMENT_SIZE);
    if ((nativeBytes(address, 1)[0]! & KIND_MASK) !== ASSOCIATED_TYPE) continue;
    if (names[seen++] === name) return { base: first - BigInt(REQUIREMENT_SIZE), address };
  }
  return null;
}

/** `type.name`, where `table` says how `type` conforms to `protocol`. */
export function associatedType(
  rt: SwiftRuntime,
  type: bigint,
  table: bigint,
  protocol: bigint,
  name: string,
): bigint {
  const found = requirement(protocol, name);
  if (!found) throw new Error(`the protocol has no associated type ${name}`);
  const metadata = rt.core.swift_getAssociatedTypeWitness(
    0n,
    table,
    type,
    found.base,
    found.address,
  ) as bigint;
  if (metadata === 0n) throw new Error(`Swift has no type for the associated type ${name}`);
  return metadata;
}
