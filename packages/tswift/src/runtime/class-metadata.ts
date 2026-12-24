/** Class metadata: Objective-C classes, and who inherits from whom. */
import { CFunction, FFIType, type Pointer } from "bun:ffi";
import type { SwiftRuntime } from ".";
import { nativeWord, nativeWords } from "./native-bytes";
import { swiftTypeName } from "./type-name";

const libraries = new WeakMap<SwiftRuntime, (name: Uint8Array) => bigint>();

/** Metadata for an Objective-C class, or null if there is none of that name. */
export function objcClassMetadata(rt: SwiftRuntime, name: string): bigint | null {
  let getClass = libraries.get(rt);
  if (!getClass) {
    const fn = CFunction({
      ptr: Number(
        rt.dl.resolveOrThrow(rt.dl.open("/usr/lib/libobjc.A.dylib"), "objc_getClass"),
      ) as Pointer,
      args: [FFIType.ptr],
      returns: FFIType.u64,
    });
    getClass = (n) => fn(n) as bigint;
    libraries.set(rt, getClass);
  }
  const cls = getClass(new TextEncoder().encode(`${name}\0`));
  return cls === 0n ? null : (rt.core.swift_getObjCClassMetadata(cls) as bigint);
}

// TargetClassMetadata (include/swift/ABI/Metadata.h): superclass is word 1,
// the Objective-C data pointer word 4 (low bits set for a Swift class), and
// the context descriptor word 8.
const SUPERCLASS = 1;
const DATA = 4;
const DESCRIPTOR = 8;

/** Metadata kinds up to this are not classes (`LastEnumeratedMetadataKind`). */
const LAST_ENUMERATED_KIND = 0x7ffn;

export function isClass(metadata: bigint): boolean {
  const kind = nativeWord(metadata);
  // 0x305 is ObjCClassWrapper: a class Swift did not define.
  return kind > LAST_ENUMERATED_KIND || kind === 0x305n;
}

/** Whether a value of a type is a reference to an object: of a class, or one of
 *  CoreFoundation's, which Swift has as `ForeignClass` (MetadataKind.def:53). */
export function isObject(metadata: bigint): boolean {
  return isClass(metadata) || nativeWord(metadata) === 0x203n;
}

/** The class object behind metadata, which Swift's own classes are and an
 *  Objective-C class's wraps (`TargetObjCClassWrapperMetadata`). */
function classObject(metadata: bigint): bigint {
  const words = nativeWords(metadata, 2);
  return words[0] === 0x305n ? words[1]! : metadata;
}

const nameable = new Map<bigint, bigint>();

/** The nearest class to an object's own that Swift could name: one whose class
 *  symbol is exported. Objective-C hands out instances of private subclasses,
 *  as `NSUnitLength.meters` does. */
export function nameableClass(rt: SwiftRuntime, metadata: bigint): bigint {
  let found = nameable.get(metadata);
  if (found !== undefined) return found;
  found = metadata;
  for (let m = metadata; m !== 0n && nativeWord(m) === 0x305n;) {
    if (rt.dl.resolveGlobal(`OBJC_CLASS_$_${swiftTypeName(rt, m)}`) !== 0n) {
      found = m;
      break;
    }
    const superclass = nativeWords(classObject(m), SUPERCLASS + 1)[SUPERCLASS]!;
    m = superclass === 0n ? 0n : (rt.core.swift_getObjCClassMetadata(superclass) as bigint);
  }
  nameable.set(metadata, found);
  return found;
}

/** Whether one class is, or inherits from, another. */
export function inheritsFrom(metadata: bigint, ancestor: bigint): boolean {
  const target = classObject(ancestor);
  for (
    let cls = classObject(metadata);
    cls !== 0n;
    cls = nativeWords(cls, SUPERCLASS + 1)[SUPERCLASS]!
  )
    if (cls === target) return true;
  return false;
}

/** Whether a class is, or inherits from, the class with this descriptor. */
export function isSubclassOf(metadata: bigint, descriptor: bigint): boolean {
  return classWithDescriptor(metadata, descriptor) !== null;
}

/** The class with this descriptor that a class is or inherits from. */
export function classWithDescriptor(metadata: bigint, descriptor: bigint): bigint | null {
  if (nativeWord(metadata) <= LAST_ENUMERATED_KIND) return null;
  for (let cls = metadata; cls !== 0n;) {
    const words = nativeWords(cls, DESCRIPTOR + 1);
    if ((words[DATA]! & 3n) === 0n) return null;
    if (words[DESCRIPTOR] === descriptor) return cls;
    cls = words[SUPERCLASS]!;
  }
  return null;
}
