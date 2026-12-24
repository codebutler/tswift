/**
 * TypeScript objects where SwiftUI needs a Swift value: something to navigate
 * to, a tag, a list's elements.
 *
 * Swift gets a value that names the object. It is `Hashable`: objects of one
 * class are equal when their `id`s are, as `Identifiable` types usually have
 * it, or when they are the same object if they have none. Each class is a type
 * of its own to SwiftUI, so `navigationDestination({ for: Landmark }, …)`
 * answers to landmarks only.
 */
import { onNativeRelease } from "../runtime/callback-release";
import { SwiftValue } from "../value";
import { adapters } from "./adapters";
import { sharedRuntime } from "../runtime/shared";

/** Objects Swift holds, by handle. */
const held = new Map<bigint, object>();
const typesByClass = new Map<object, bigint>();
const objectTypes = new Set<bigint>();

function hold(object: object): bigint {
  const id = onNativeRelease(() => held.delete(id));
  held.set(id, object);
  return id;
}

/** How many objects Swift holds. For tests. */
export function heldObjectCount(): number {
  return held.size;
}

/** The Swift type of a class's objects. */
export function objectType(cls: object): bigint {
  let type = typesByClass.get(cls);
  if (type === undefined) {
    type = adapters().bs_ui_value_type(BigInt(typesByClass.size)) as bigint;
    typesByClass.set(cls, type);
    objectTypes.add(type);
  }
  return type;
}

let nextKey = 1n;
const keysByIdentity = new WeakMap<object, bigint>();
const keysById = new Map<object, Map<unknown, bigint>>();

/** The same for equal objects of a class, and for no others. */
function keyOf(object: object): bigint {
  if ("id" in object && (typeof object.id !== "object" || object.id === null)) {
    let keys = keysById.get(object.constructor);
    if (!keys) keysById.set(object.constructor, (keys = new Map()));
    let key = keys.get(object.id);
    if (key === undefined) keys.set(object.id, (key = nextKey++));
    return key;
  }
  const same = "id" in object ? (object.id as object) : object;
  let key = keysByIdentity.get(same);
  if (key === undefined) keysByIdentity.set(same, (key = nextKey++));
  return key;
}

/** Held weakly: a value holds its object. */
const values = new WeakMap<object, WeakRef<SwiftValue>>();

/** The Swift value standing for an object. */
export function objectValue(object: object): SwiftValue {
  const cached = values
    .get(object)
    ?.deref();
  if (cached && !cached.isDestroyed) return cached;
  const value = SwiftValue.initialized(
    objectType(object.constructor),
    sharedRuntime(),
    (address) => {
      adapters().bs_ui_value_init(address, hold(object), keyOf(object));
    },
  );
  values.set(object, new WeakRef(value));
  return value;
}

const elementTypes = new Map<bigint, bigint>();

/** The Swift type of list elements identified by values of type `id`. */
export function elementType(id: bigint): bigint {
  let type = elementTypes.get(id);
  if (type === undefined) {
    type = adapters().bs_ui_element_type(id) as bigint;
    if (type === 0n) throw new TypeError("a list's ids must be Hashable");
    elementTypes.set(id, type);
    objectTypes.add(type);
  }
  return type;
}

/** What a list holds: Swift only ever sees that it has something. */
class Element {
  constructor(readonly value: unknown) {}
}

export function elementValue(value: unknown, id: SwiftValue): SwiftValue {
  return SwiftValue.initialized(elementType(id.metadata), sharedRuntime(), (address) => {
    adapters().bs_ui_element_init(address, hold(new Element(value)), id.ptr, id.metadata);
  });
}

/** What a value made here stands for, or null for any other value. */
export function objectOf(address: bigint, metadata: bigint): { readonly value: unknown } | null {
  if (!objectTypes.has(metadata)) return null;
  const object = held.get(adapters().bs_ui_object_id(address) as bigint);
  if (object === undefined) throw new Error("Swift gave back an object it had already released");
  return object instanceof Element ? object : { value: object };
}
