/**
 * Swift types and values as TypeScript objects.
 *
 *     const { Text, Font } = types("SwiftUI");
 *     Text("Hello").font(Font.title2).padding(8)
 *
 * A type is called to make a value, and has its static members and cases. A
 * value has every member its type has, and those of the protocols it conforms
 * to. Which function a name and its arguments mean is decided when called, by
 * `FunctionLibrary`.
 */
import { ptr } from "bun:ffi";
import { functionCatalog } from "../../generated/api/_functions";
import { sharedRuntime } from "../runtime/shared";
import type { CatalogFunction } from "../codegen/function-catalog";
import type * as Swift from "../../generated/api/Swift";
import { retain, swiftBridge } from "../objc/runtime";
import {
  extensible,
  swiftClass,
  writtenObject,
  type Extensible,
  type JSClass,
  type SwiftBody,
  type SwiftMembers,
} from "../objc/subclass";
import { inheritsFrom, isClass, isObject, nameableClass } from "../runtime/class-metadata";
import { keepAlive, nativeWord } from "../runtime/native-bytes";
import { FunctionLibrary, isPlainResult } from "../runtime/function-call";
import { isSwiftValueHolder, SwiftValue, toSwiftValue, type SwiftValueHolder } from "../value";
import { objectOf, objectType, objectValue } from "./objects";
import type { cases, members, Metatype, ObjCObject, SwiftMetatype } from "./types";

export const swift: FunctionLibrary = new FunctionLibrary(sharedRuntime(), functionCatalog, {
  wrap: (value) => valueObject(value),
  box: objectValue,
  boxType: objectType,
  unbox: (address, metadata) => objectOf(address, metadata) ?? writtenIn(address, metadata),
});

/** An object of a class that extends one of Swift's or Objective-C's is what
 *  TypeScript made of it. */
function writtenIn(address: bigint, metadata: bigint): { readonly value: object } | null {
  const object = isClass(metadata) ? writtenObject(nativeWord(address)) : null;
  return object && { value: object };
}

// An Objective-C object is a Swift value too: a reference, with a type.
swiftBridge.valueOf = (object) => {
  const { rt, types } = swift;
  const metadata = nameableClass(rt, types.core.swift_getObjectType(object) as bigint);
  const reference = new BigUint64Array([object]);
  const value = SwiftValue.copying(BigInt(ptr(reference)), metadata, rt);
  keepAlive(reference);
  return value;
};

swiftBridge.typeOf = (cls) => swift.types.core.swift_getObjCClassMetadata(cls) as bigint;

/** Members TypeScript adds to every value, as a Swift extension would. Each may
 *  pass a call on to Swift's member of the same name. */
export const extensions = new Map<
  string,
  (self: SwiftValue, args: readonly unknown[], original: (() => unknown) | null) => unknown
>();

/** Runs a change to a value, telling whoever owns it. */
type Change = (apply: () => void) => void;

class SwiftObject implements SwiftValueHolder {
  constructor(
    readonly _swiftValue: SwiftValue,
    readonly change: Change | null,
  ) {}
}

const objects: ProxyHandler<SwiftObject> = {
  get(target, name) {
    if (name === "_swiftValue") return target._swiftValue;
    if (typeof name !== "string") return undefined;
    // An object's address, as Objective-C wrappers have it.
    if (name === "_ptr")
      return isObject(target._swiftValue.metadata) ? target._swiftValue.object : undefined;
    return member(target._swiftValue, name, target.change);
  },
  set(target, name, value) {
    const { _swiftValue: self, change } = target;
    const setter = typeof name === "string" ? swift.members(self, `${name}=`)[0] : undefined;
    if (setter === undefined) return false;
    const assign = (): void => swift.assign(self, name as string, value);
    if (change && setter.mutating) change(assign);
    else assign();
    return true;
  },
  has: (target, name) =>
    name === "_swiftValue" ||
    (name === "_ptr" && isObject(target._swiftValue.metadata)) ||
    (typeof name === "string" && swift.members(target._swiftValue, name).length > 0),
};

/** A value's member: what a property holds, or a method to call. `above`: the
 *  class whose own it is to be, for `super`. */
export function member(
  self: SwiftValue,
  name: string,
  change: Change | null = null,
  above?: bigint,
): unknown {
  const extension = extensions.get(name);
  const found = swift.members(self, name);
  if (extension) {
    return (...args: unknown[]): unknown =>
      extension(
        self,
        args,
        found.length === 0
          ? null
          : () => swift.take(swift.callMember(self, name, args, undefined, above)),
      );
  }
  if (found.length === 0)
    return name.startsWith("$") && swift.members(self, name.slice(1)).length > 0
      ? method(self, name.slice(1), change, above)
      : undefined;
  return named(
    found,
    () => swift.take(swift.read(self, name, above)),
    () => method(self, name, change, above),
  );
}

/** What a name is: a property's value, a function, or both. Swift tells `.glass`
 *  from `.glass(…)` by the call, so a value that is an object can be called
 *  too. A string or a number cannot, and its function is `$name`. */
function named(
  found: readonly CatalogFunction[],
  read: () => unknown,
  call: () => (...args: unknown[]) => unknown,
): unknown {
  const getter = found.find((f) => f.kind === "getter");
  if (!getter) return call();
  if (found.every((f) => f.kind === "getter")) return read();
  let value: unknown;
  // What a generic property holds is known once it is read.
  const open = getter.result.k === "param" || getter.result.k === "member";
  if (open || isPlainResult(getter.result)) {
    value = read();
    if (!open || !isSwiftValueHolder(value)) return value;
  }
  const held = (): object => (value ??= read()) as object;
  return new Proxy(call(), {
    get: (_target, key) => Reflect.get(held(), key),
    has: (_target, key) => Reflect.has(held(), key),
  });
}

function method(
  self: SwiftValue,
  name: string,
  change: Change | null,
  above?: bigint,
): (...args: unknown[]) => unknown {
  const found = swift.members(self, name);
  return (...args) => {
    const call = (): unknown => swift.take(swift.callMember(self, name, args, undefined, above));
    if (!change || !found.some((f) => f.mutating)) return call();
    let result: unknown;
    change(() => {
      result = call();
    });
    return result;
  };
}

/** A Swift value with its members. `change` runs around each mutating call. */
export function valueObject(value: SwiftValue, change: Change | null = null): SwiftValueHolder {
  return new Proxy(new SwiftObject(value, change), objects);
}

/** Swift's members of a JavaScript value, `asSwift(1234.5).formatted()`, or of
 *  an Objective-C object: `asSwift(objc.NSURLSession.sharedSession, NSURLSession)`.
 *  Of an object of a class written in TypeScript they are what Swift calls. One
 *  of CoreFoundation's has to be given its type so, `asSwift({ _ptr: context },
 *  CGContextRef)`, which is not checked: Swift cannot tell those apart either.
 *  A struct or an enum of C's needs its type too: `asSwift(rect, CGRect).insetBy(…)`. */
export function asSwift(value: number): Swift.Double;
export function asSwift(value: string): Swift.String;
export function asSwift<T, M>(value: T, type: SwiftMetatype<T> & { readonly [members]: M }): M;
export function asSwift<T>(object: ObjCObject | SwiftValueHolder, type: SwiftMetatype<T>): T;
export function asSwift(value: unknown, type?: SwiftMetatype<unknown>): unknown {
  const context = (type && contexts.get(type)?.context) ?? "";
  if (type && isObjCObject(value) && swift.types.isForeign(context)) {
    const reference = new BigUint64Array([value._ptr]);
    const made = SwiftValue.copying(BigInt(ptr(reference)), type.metadata, swift.rt);
    keepAlive(reference);
    return valueObject(made);
  }
  const imported = swift.imported(context, value);
  if (imported) return valueObject(imported);
  const made = swift.value(value);
  if (type && !isOne(made.metadata, type))
    throw new TypeError(
      `${swift.types.name(made.metadata)} is not ${context || swift.types.name(type.metadata)}`,
    );
  return valueObject(made);
}

const isObjCObject = (value: unknown): value is ObjCObject =>
  typeof value === "object" && value !== null && "_ptr" in value && typeof value._ptr === "bigint";

/** Whether objects of a class are of `type`, with whatever arguments if that is
 *  generic and says none. */
function isOne(cls: bigint, type: SwiftMetatype<unknown>): boolean {
  if (!isClass(cls)) return false;
  const named = contexts.get(type);
  return named !== undefined && swift.knownType(named.context, named.typeArgs) === null
    ? swift.types.ancestor(cls, named.context) !== null
    : inheritsFrom(cls, type.metadata);
}

/** What each of a type's initializers takes. */
interface ObjCType<T> {
  readonly prototype: T;
  wrap(object: bigint): unknown;
}
type Initializers<F> = F extends {
  (...args: infer A): unknown;
  (...args: infer B): unknown;
  (...args: infer C): unknown;
  (...args: infer D): unknown;
}
  ? A | B | C | D
  : never;

/**
 * The Objective-C object that a Swift object also is, with the methods it has
 * there: `asObjC(NSHostingView({ rootView }), NSView)`. Of a class it is one
 * that a class in TypeScript can extend, to override those methods:
 *
 *     class Host extends asObjC(NSHostingView, NSView) { mouseDown(event) { … } }
 *     new Host({ rootView: Text("Hello") })
 */
export function asObjC<F extends (...args: never[]) => unknown, S extends object, T extends object>(
  cls: F & SwiftMetatype<S>,
  type: ObjCType<T>,
): new (...args: Initializers<F>) => T & S;
export function asObjC<T extends object>(value: SwiftValueHolder, type: ObjCType<T>): T;
export function asObjC(
  value: SwiftValueHolder | ((...args: unknown[]) => SwiftValueHolder | null),
  type: ObjCType<object>,
): unknown {
  const named = typeof value === "function" ? contexts.get(value) : undefined;
  return named
    ? swiftClass(membersOf(named.context, named.typeArgs, true))
    : type.wrap(objectIn(value as SwiftValueHolder));
}

function objectIn(value: SwiftValueHolder): bigint {
  const { metadata, ptr: address } = toSwiftValue(value);
  if (!isClass(metadata)) throw new TypeError(`${swift.types.name(metadata)} is not a class`);
  const object = nativeWord(address);
  keepAlive(value);
  return object;
}

/** One of an enum's cases. */
export type Case<C> = { [K in keyof C]: { readonly name: K; readonly value: C[K] } }[keyof C];

/**
 * Swift's `switch`: which case an enum has, and what that carries, which is
 * `undefined` for nothing and an array for several values.
 *
 *     const its = caseOf(model.availability);
 *     if (its.name === "unavailable") console.log(caseOf(its.value).name);
 */
export function caseOf<C extends object>(
  value: SwiftValueHolder & { readonly [cases]: C },
): Case<C> {
  if (!isSwiftValueHolder(value)) throw new TypeError(`${String(value)} is not an enum of Swift's`);
  return swift.caseOf(toSwiftValue(value)) as Case<C>;
}

/** Swift's `==`. Values of different types are not equal. */
export function equal(a: SwiftValueHolder, b: SwiftValueHolder): boolean {
  return swift.equal(toSwiftValue(a), toSwiftValue(b));
}

/**
 * Whether two values are equal as Swift would see them: numbers and strings by
 * value, arrays and plain objects (Swift's arrays and structs) by what they
 * hold, Swift values by their own `==`, and any other object by identity.
 * False when it cannot tell.
 */
export function same(a: unknown, b: unknown, within: readonly object[] = []): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const prototype: unknown = Object.getPrototypeOf(a);
  if (prototype !== Object.getPrototypeOf(b) || within.includes(a)) return false;
  if (prototype === SwiftObject.prototype) {
    const [x, y] = [toSwiftValue(a as SwiftValueHolder), toSwiftValue(b as SwiftValueHolder)];
    return x.metadata === y.metadata && swift.isEquatable(x) && swift.equal(x, y);
  }
  if (prototype !== Array.prototype && prototype !== Object.prototype) return false;
  return sameFields(a, b, (x, y) => same(x, y, [...within, a]));
}

/** Whether two objects have the same fields. One that is computed when read is
 *  equal to nothing. */
export function sameFields(
  a: object,
  b: object,
  compare: (a: unknown, b: unknown) => boolean,
): boolean {
  const keys = Reflect.ownKeys(a);
  return (
    keys.length === Reflect.ownKeys(b).length &&
    keys.every((key) => {
      const x = Reflect.getOwnPropertyDescriptor(a, key)!;
      const y = Reflect.getOwnPropertyDescriptor(b, key);
      return y !== undefined && "value" in x && "value" in y && compare(x.value, y.value);
    })
  );
}

/** `value` as something a model or view owns, so that mutating it counts as
 *  assigning it: `model.path.append(item)`. */
export function owned(value: unknown, change: Change): unknown {
  return typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === SwiftObject.prototype &&
    "_swiftValue" in value &&
    value._swiftValue instanceof SwiftValue
    ? valueObject(value._swiftValue, change)
    : value;
}

const cache = new Map<string, unknown>();

/** A generic type with its arguments: `specialized(Measurement, NSUnitLength)`
 *  is Swift's `Measurement<UnitLength>`. Only what cannot be told from a
 *  function's arguments needs it, such as a static member of a generic type. */
export function specialized<T>(type: T, ...args: readonly Metatype<unknown>[]): T {
  const context = contexts.get(type)?.context;
  if (context === undefined) throw new TypeError("only a Swift type can be specialized");
  return typeObject<T>(
    context,
    args.map((a) => swift.typeNamed(a)),
  );
}

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
// `T extends unknown` has TypeScript wait until it knows what `T` is.
type IsReadonly<T, K extends keyof T> = T extends unknown
  ? Same<{ [P in K]: T[P] }, { readonly [P in K]: T[P] }>
  : never;

/** What `keyPath` gives: `KeyPath` for a property that can only be read. One of
 *  the other two for the rest; which one, its class says when it is used. */
export type PathTo<T, K> = K extends "self"
  ? Swift.WritableKeyPath
  : K extends keyof T
    ? IsReadonly<T, K> extends true
      ? Swift.KeyPath
      : Swift.ReferenceWritableKeyPath
    : Swift.KeyPath;

/** Swift's `\Type.name`, one of a type's properties as a value:
 *  `keyPath(EnvironmentValues, "colorScheme")`. Of the value itself it is
 *  `keyPath(Type, "self")`. Two are put together with `appending`. */
export function keyPath<T, const K extends "self" | (T extends object ? keyof T & string : string)>(
  type: SwiftMetatype<T>,
  name: K,
): PathTo<T, K> {
  return swift.take(swift.keyPath(swift.typeNamed(type), name)) as PathTo<T, K>;
}

const contexts = new Map<
  unknown,
  { readonly context: string; readonly typeArgs: readonly bigint[] }
>();

/** The type, protocol or module called `context`. */
export function typeObject<T = unknown>(context: string, typeArgs: readonly bigint[] = []): T {
  const key = [context, ...typeArgs].join();
  let made = cache.get(key);
  if (made === undefined) {
    const known = new Map<string, unknown>();
    let traps: Extensible | null = null;
    const type = (): Extensible => {
      if (!swift.isClass(context)) throw new TypeError(`${context} is not a class`);
      return (traps ??= extensible(() => made as object, membersOf(context, typeArgs, false)));
    };
    const make = (args: unknown[]): unknown =>
      swift.take(swift.call(context, "init", args, undefined, typeArgs));
    made = new Proxy(
      function type() {
        /* called through `apply` */
      },
      {
        apply: (_target, _this, args: unknown[]) => make(args),
        construct(_target, args: unknown[], target) {
          if (target !== made) {
            const extended = type();
            if (!swift.isOpen(context))
              throw new TypeError(`${context} is not open: only its own library can extend it`);
            return extended.construct(args, target as JSClass);
          }
          const object = make(args);
          if (object === null)
            throw new Error(`${context} could not be made: its initializer gave nil`);
          return object as object;
        },
        has: (_target, name) => name === "metadata",
        get(_target, name, receiver: unknown) {
          if (receiver !== made && typeof receiver === "function")
            return type().get(receiver as JSClass, name);
          if (name === Symbol.hasInstance)
            return (value: unknown) => isValueOf(value, made as SwiftMetatype<unknown>);
          if (typeof name !== "string") return undefined;
          if (name === "prototype") return swift.isClass(context) ? type().prototype() : undefined;
          if (name === "metadata") return swift.type(context, typeArgs).metadata;
          if (known.has(name)) return known.get(name);
          const found = staticMember(context, name, typeArgs);
          // Reading a property runs its getter each time; the rest stay the same.
          if (typeof found === "function" && !isSwiftValueHolder(found)) known.set(name, found);
          return found;
        },
        set: (_target, name, value, receiver: unknown) =>
          receiver !== made &&
          typeof receiver === "function" &&
          type().set(receiver as JSClass, name, value),
      },
    );
    cache.set(key, made);
    contexts.set(made, { context, typeArgs });
  }
  return made as T;
}

function staticMember(context: string, name: string, typeArgs: readonly bigint[]): unknown {
  if (swift.isContext(`${context}.${name}`)) return typeObject(`${context}.${name}`, typeArgs);
  const call = (...args: unknown[]): unknown =>
    swift.take(swift.call(context, name, args, undefined, typeArgs));
  const functions = swift.statics(context, name);
  if (functions.length > 0)
    return named(
      functions,
      () => swift.take(swift.readStatic(context, name, typeArgs)),
      () => call,
    );
  if (
    name.startsWith("$") &&
    swift
      .statics(context, name.slice(1))
      .some((f) => f.kind === "getter")
  ) {
    return (...args: unknown[]): unknown =>
      swift.take(swift.call(context, name.slice(1), args, undefined, typeArgs));
  }
  const kind = swift.enumCaseKind(context, name);
  if (kind !== null) return kind === "payload" ? call : call();
  return inheritedStatic(context, name, typeArgs);
}

/** What a superclass has, or a protocol gives each type that conforms to it:
 *  `SHA256.hash(…)`. */
function inheritedStatic(context: string, name: string, typeArgs: readonly bigint[]): unknown {
  const type = swift.knownType(context, typeArgs);
  if (type === null) swift.requireArguments(context, name);
  const found = type === null ? undefined : staticOf(type, name);
  if (found === undefined && type !== null) swift.requireContext(type, name);
  return found;
}

/** A static member of a type, or that a class which it inherits from has. */
function staticOf(type: bigint, name: string, above?: bigint): unknown {
  const [found] = swift.inheritedStatics(type, name);
  if (!found) return undefined;
  const { context: from, typeArgs: given, functions } = found;
  return named(
    functions,
    () => swift.take(swift.readStatic(from, name, given, type, above)),
    () =>
      (...args) =>
        swift.take(swift.call(from, name, args, undefined, given, type, above)),
  );
}

// ── Classes to extend ──────────────────────────────────────────────

/** `instanceof`: Swift's `is`. A type that is generic and says no arguments
 *  has the values of all. */
function isValueOf(value: unknown, type: SwiftMetatype<unknown>): boolean {
  // One that is both a property and a function is a function (`named`).
  if (
    value === null ||
    (typeof value !== "object" && typeof value !== "function") ||
    !isSwiftValueHolder(value)
  )
    return false;
  const { metadata } = toSwiftValue(value);
  const { context, typeArgs } = contexts.get(type)!;
  if (swift.isClass(context)) return isOne(metadata, type);
  if (swift.isProtocol(context)) return swift.types.witness(metadata, context) !== 0n;
  return (
    swift.types.isA(metadata, context) && (typeArgs.length === 0 || metadata === type.metadata)
  );
}

/** An object as Swift's value. `isLent`: it keeps no reference, for one that
 *  may be going, which Swift lets nobody keep. */
function objectNamed(object: bigint, isLent: boolean): SwiftValue {
  const { rt, types } = swift;
  const metadata = types.core.swift_getObjectType(object) as bigint;
  const reference = new BigUint64Array([object]);
  const at = BigInt(ptr(reference));
  if (!isLent) {
    const value = SwiftValue.copying(at, metadata, rt);
    keepAlive(reference);
    return value;
  }
  const value = new SwiftValue(at, metadata, rt, { unmanaged: true });
  lentReferences.set(value, reference);
  return value;
}

const lentReferences = new WeakMap<SwiftValue, BigUint64Array>();

function memberOf(
  target: bigint,
  name: string,
  isStatic: boolean,
  above: bigint,
  isLent = false,
): unknown {
  const from = above === 0n ? undefined : above;
  return isStatic
    ? staticOf(target, name, from)
    : member(objectNamed(target, isLent), name, null, from);
}

function assignMember(
  target: bigint,
  name: string,
  value: unknown,
  isStatic: boolean,
  above: bigint,
  isLent = false,
): boolean {
  const from = above === 0n ? undefined : above;
  if (isStatic) {
    const [setter] = swift.inheritedStatics(target, `${name}=`);
    if (setter)
      void swift.call(
        setter.context,
        `${name}=`,
        [value],
        undefined,
        setter.typeArgs,
        target,
        from,
      );
    return setter !== undefined;
  }
  const object = objectNamed(target, isLent);
  if (swift.members(object, `${name}=`).length === 0) return false;
  swift.assign(object, name, value, from);
  return true;
}

function membersOf(context: string, typeArgs: readonly bigint[], isObjC: boolean): SwiftMembers {
  return {
    name: context,
    isObjC,
    make(args) {
      const made = swift.take(swift.call(context, "init", args, undefined, typeArgs));
      if (made === null) return 0n;
      if (!isSwiftValueHolder(made))
        throw new TypeError(
          `${context} is made by an async initializer, which 'new' cannot wait for`,
        );
      const object = retain(objectIn(made));
      toSwiftValue(made).destroy();
      return object;
    },
    type: () => swift.knownType(context, typeArgs),
    find(cls, name, isStatic) {
      const functions = swift.inherited(cls, name, isStatic);
      const open = swift.overridable(cls, name, isStatic);
      if (functions.length === 0 && typeof open !== "string") return null;
      return {
        isProperty: functions.some((f) => f.kind === "getter"),
        isMethod: functions.some((f) => f.kind === "function"),
        closed: typeof open === "string" ? open : null,
        implement(superclass, { get, set, call }) {
          const all = (n: string, kind: CatalogFunction["kind"]): readonly CatalogFunction[] => {
            const found = swift.overridable(superclass, n, isStatic);
            return typeof found === "string" ? [] : found.filter((f) => f.kind === kind);
          };
          if (call) {
            const accessors =
              name === "subscript" || name === "setSubscript"
                ? all("setSubscript", "function")
                : [];
            // Through Swift, which knows where each is, written here or not.
            const written =
              (n: string): SwiftBody =>
              (self, args) =>
                (
                  memberOf(self, n, isStatic, 0n, true) as (...given: readonly unknown[]) => unknown
                )(...args);
            return [
              ...all(name, "function").flatMap((f) => swift.implement(f, superclass, call)),
              ...accessors.flatMap((f) =>
                swift.implementModify(f, superclass, written("subscript"), written("setSubscript")),
              ),
            ];
          }
          const setters = all(`${name}=`, "setter");
          const assign: SwiftBody =
            set ??
            ((self, [value]) => {
              assignMember(self, name, value, isStatic, superclass, true);
            });
          return [
            ...all(name, "getter").flatMap((f) => swift.implement(f, superclass, get!)),
            ...setters.flatMap((f) => [
              ...(set ? swift.implement(f, superclass, set) : []),
              ...swift.implementModify(f, superclass, get!, assign),
            ]),
          ];
        },
      };
    },
    get: memberOf,
    set: assignMember,
  };
}
