/** The Swift runtime of this process: its functions, and its memory. */
import { CFunction, dlopen, FFIType, type Pointer } from "bun:ffi";
import { DlsymHelper } from "./dlsym-helper";

const LIBRARY = "/usr/lib/swift/libswiftCore.dylib";
const { u32, u64 } = FFIType;

/** Declared in include/swift/Runtime/{HeapObject,Metadata,Casting}.h. A
 *  `MetadataResponse` is two words, of which the first is the metadata. */
const SCHEMA = {
  swift_slowAlloc: { args: [u64, u64], returns: u64 },
  swift_slowDealloc: { args: [u64, u64, u64], returns: FFIType.void },
  swift_lookUpClassMethod: { args: [u64, u64, u64], returns: u64 },
  swift_retain: { args: [u64], returns: u64 },
  swift_release: { args: [u64], returns: FFIType.void },
  swift_unknownObjectRetain: { args: [u64], returns: u64 },
  swift_unknownObjectRelease: { args: [u64], returns: FFIType.void },
  swift_conformsToProtocol: { args: [u64, u64], returns: u64 },
  swift_dynamicCast: { args: [u64, u64, u64, u64, u64], returns: FFIType.bool },
  // Gives the box, and in another register where the value goes.
  swift_allocBox: { args: [u64], returns: u64 },
  swift_projectBox: { args: [u64], returns: u64 },
  swift_getAssociatedTypeWitness: { args: [u64, u64, u64, u64, u64], returns: u64 },
  swift_getDynamicType: { args: [u64, u64, FFIType.bool], returns: u64 },
  swift_getExistentialTypeMetadata: { args: [u64, u64, u64, u64], returns: u64 },
  swift_getFunctionTypeMetadata0: { args: [u64, u64], returns: u64 },
  swift_getGenericMetadata: { args: [u64, u64, u64], returns: u64 },
  swift_getMetatypeMetadata: { args: [u64], returns: u64 },
  swift_getObjCClassMetadata: { args: [u64], returns: u64 },
  swift_getObjectType: { args: [u64], returns: u64 },
  swift_getOpaqueTypeMetadata: { args: [u64, u64, u64, u32], returns: u64 },
  swift_getTupleTypeMetadata: { args: [u64, u64, u64, u64, u64], returns: u64 },
  swift_getTypeByMangledNameInContext: { args: [u64, u64, u64, u64], returns: u64 },
} as const;

export type SwiftCore = ReturnType<typeof dlopen<typeof SCHEMA>>["symbols"];

export class SwiftRuntime {
  readonly dl = new DlsymHelper();
  readonly core: SwiftCore = dlopen(LIBRARY, SCHEMA).symbols;
  /** The standard library, to look symbols up in. */
  readonly swiftCore: bigint = this.dl.open(LIBRARY);
  /** bun never frees a `CFunction`, so there is one for each address. */
  private readonly accessors = new Map<bigint, (request: bigint) => bigint>();

  alloc(size: number, alignment = 8): bigint {
    return this.core.swift_slowAlloc(BigInt(size), BigInt(alignment - 1)) as bigint;
  }

  dealloc(address: bigint): void {
    this.core.swift_slowDealloc(address, 0n, 0n);
  }

  retain(object: bigint): void {
    this.core.swift_retain(object);
  }

  release(object: bigint): void {
    this.core.swift_release(object);
  }

  /** Call a type's metadata accessor, for the complete metadata. */
  callAccessor(address: bigint): bigint {
    let accessor = this.accessors.get(address);
    if (!accessor) {
      const fn = CFunction({ ptr: Number(address) as Pointer, args: [u64], returns: u64 });
      accessor = (request) => fn(request) as bigint;
      this.accessors.set(address, accessor);
    }
    return accessor(0n);
  }

  /** The witness table for `type: protocol`; 0n if it does not conform. */
  conformance(metadata: bigint, protocolDescriptor: bigint): bigint {
    return this.core.swift_conformsToProtocol(metadata, protocolDescriptor) as bigint;
  }

  /**
   * The type a mangled name stands for; 0n if there is none. `address` is
   * where the name is: it may refer to other places by their distance from it.
   * What it says of generic parameters is about those of `context`, a type's
   * descriptor, for which `genericArgs` has the arguments.
   */
  typeByMangledName(address: bigint, length: number, context = 0n, genericArgs = 0n): bigint {
    return this.core.swift_getTypeByMangledNameInContext(
      address,
      BigInt(length),
      context,
      genericArgs,
    ) as bigint;
  }
}
