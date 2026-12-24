/**
 * Metadata for a generic type with its arguments.
 *
 * `swift_getGenericMetadata` takes the arguments that tell one instance from
 * another: the type parameters, then a witness table for each conformance the
 * type itself requires. A type's descriptor lists those requirements
 * (include/swift/ABI/GenericContext.h).
 */
import { ptr } from "bun:ffi";
import { symbolicMangledNameLength } from "./field-reflection";
import type { SwiftRuntime } from ".";
import { nativeBytes, nativeWord } from "./native-bytes";

/** `ContextDescriptorKind::Class` (ABI/MetadataValues.h). */
const CLASS = 16;
/** Where the generic header is: a class's descriptor has 11 words, a struct's
 *  and an enum's seven, and then there are two for caching. */
const HEADER = { class: 0x34, value: 0x24 } as const;
const HEADER_SIZE = 8;
/** `GenericRequirementDescriptor`: flags, the parameter, the protocol. */
const REQUIREMENT_SIZE = 12;
const KIND_MASK = 0x1f;
const PROTOCOL = 0;
const HAS_KEY_ARGUMENT = 0x80;

/** `GenericParamKind` (ABI/MetadataValues.h:2229), but for a plain type. */
const PARAM_KIND_MASK = 0x3f;
const NOT_A_TYPE: Readonly<Record<number, string>> = {
  1: "takes any number of types",
  2: "takes a number as a parameter",
};

function view(address: bigint, size: number): DataView {
  const bytes = nativeBytes(address, size);
  return new DataView(bytes.buffer, bytes.byteOffset, size);
}

/** A requirement's protocol, by a relative pointer whose lowest bit says that
 *  it is to a pointer. The next marks an Objective-C protocol, which has no
 *  witness table and so no key argument. */
function protocolOf(at: bigint): bigint {
  const offset = view(at, 4).getInt32(0, true);
  const address = at + BigInt(offset & ~3);
  return (offset & 1) === 0 ? address : nativeWord(address);
}

/** Where a generic type's descriptor has its header. */
function headerAt(descriptor: bigint): bigint {
  const isClass = (view(descriptor, 4).getUint32(0, true) & KIND_MASK) === CLASS;
  return descriptor + BigInt(isClass ? HEADER.class : HEADER.value);
}

/** How many parameters a generic type has, with those of the types it is in. */
export function parameterCount(descriptor: bigint): number {
  return view(headerAt(descriptor), HEADER_SIZE).getUint16(0, true);
}

export function boundMetadata(
  rt: SwiftRuntime,
  descriptor: bigint,
  args: readonly bigint[],
  name: string,
): bigint {
  const at = headerAt(descriptor);
  const header = view(at, HEADER_SIZE);
  const [params, requirements, keys] = [0, 2, 4].map((offset) =>
    header.getUint16(offset, true),
  ) as [number, number, number];
  if (params !== args.length)
    throw new Error(`${name} has ${params} generic parameters, not ${args.length}`);

  nativeBytes(at + BigInt(HEADER_SIZE), params).forEach((flags) => {
    const why = NOT_A_TYPE[flags & PARAM_KIND_MASK];
    if (why !== undefined) throw new Error(`${name} ${why}`);
  });

  const key = new BigUint64Array(Math.max(keys, params, 1));
  key.set(args);
  let known = params;
  // One byte for each parameter, and then a multiple of four.
  const first = at + BigInt(HEADER_SIZE + Math.ceil(params / 4) * 4);
  for (let i = 0; i < requirements && known < keys; i++) {
    const requirement = first + BigInt(i * REQUIREMENT_SIZE);
    const fields = view(requirement, REQUIREMENT_SIZE);
    const flags = fields.getUint32(0, true);
    if ((flags & KIND_MASK) !== PROTOCOL || (flags & HAS_KEY_ARGUMENT) === 0) continue;
    // `T`, or a type reached through what is known so far, `T.Element`.
    const subject = requirement + 4n + BigInt(fields.getInt32(4, true));
    const type = rt.typeByMangledName(
      subject,
      symbolicMangledNameLength(subject),
      descriptor,
      BigInt(ptr(key)),
    );
    if (type === 0n)
      throw new Error(`${name}: cannot tell which type its requirement ${i} is about`);
    const table = rt.conformance(type, protocolOf(requirement + 8n));
    if (table === 0n)
      throw new Error(`${name}: an argument does not conform to what the type requires`);
    key[known++] = table;
  }
  if (known < keys)
    throw new Error(`${name} has ${keys} key arguments; its requirements account for ${known}`);
  const metadata = rt.core.swift_getGenericMetadata(0n, BigInt(ptr(key)), descriptor) as bigint;
  if (metadata === 0n) throw new Error(`Swift has no metadata for ${name}`);
  return metadata;
}
