/**
 * Classes written in TypeScript that extend an Objective-C one, or one of
 * Swift's, which is a class of Objective-C's too:
 *
 *     class Canvas extends NSView {
 *       strokes = 0;
 *       get acceptsFirstResponder() { return true; }
 *       drawRect(rect) { super.drawRect(rect); this.strokes += 1; }
 *     }
 *     const canvas = Canvas.alloc().initWithFrame([0, 0, 100, 100]);
 *
 * Objective-C gets a class of its own for each, with the methods that the
 * headers declare and TypeScript writes again. Those that only Swift has are
 * not among a class's methods but in a table that it ends with, which Swift
 * alone can say anything of (`SwiftMembers`). An object has two halves, the
 * one that Objective-C knows and the TypeScript object with the fields; they
 * are one object to both sides, for as long as either has it.
 */
import { CString, dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import type * as Generated from "../../generated/objc/_methods";
import type { MethodTable } from "./api";
import { autoreleasepool } from "./autorelease-pool";
import { methodBlock } from "./block";
import { createImplementation, type Callback, type PassedType } from "./callback";
import { argumentTypes, parseEncoding, RESULT, resultType, whyUnpassable } from "./encoding";
import { givesAway, levelNames, memberOf } from "./members";
import { nativeWords } from "../runtime/native-bytes";
import {
  isExiting,
  readMember,
  selectorCandidates,
  send,
  setProperty,
  setSubclassLookup,
  swiftBridge,
  wrapInstance,
  type WrapperOwnership,
} from "./runtime";

const { u64, bool, void: nothing } = FFIType;
const { symbols: objc } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: u64 },
  objc_getProtocol: { args: [FFIType.cstring], returns: u64 },
  objc_allocateClassPair: { args: [u64, FFIType.cstring, u64], returns: u64 },
  objc_registerClassPair: { args: [u64], returns: nothing },
  objc_retain: { args: [u64], returns: u64 },
  objc_release: { args: [u64], returns: nothing },
  objc_initWeakOrNil: { args: [FFIType.ptr, u64], returns: u64 },
  objc_destroyWeak: { args: [FFIType.ptr], returns: nothing },
  object_getClass: { args: [u64], returns: u64 },
  object_setClass: { args: [u64, u64], returns: u64 },
  class_getSuperclass: { args: [u64], returns: u64 },
  class_getName: { args: [u64], returns: FFIType.cstring },
  class_getInstanceMethod: { args: [u64, u64], returns: u64 },
  class_addMethod: { args: [u64, u64, u64, FFIType.ptr], returns: bool },
  method_getTypeEncoding: { args: [u64], returns: FFIType.cstring },
  sel_registerName: { args: [FFIType.cstring], returns: u64 },
});
const {
  symbols: { objc_msgSend: message },
} = dlopen("/usr/lib/libobjc.A.dylib", { objc_msgSend: { args: [u64, u64], returns: u64 } });
const {
  symbols: { free },
} = dlopen("/usr/lib/libSystem.B.dylib", { free: { args: [u64], returns: nothing } });

const cstr = (text: string): Buffer => Buffer.from(`${text}\0`);
const selector = (name: string): bigint => objc.sel_registerName(cstr(name)) as bigint;
const superclassOf = (cls: bigint): bigint => objc.class_getSuperclass(cls) as bigint;
const nameOf = (cls: bigint): string => String(objc.class_getName(cls));

export type JSClass = abstract new (...args: never[]) => object;

/** What a class in TypeScript extends in the end: a class of Objective-C, or
 *  one of Swift's, whose objects Swift makes, and of whatever class it says. */
type Base = { readonly cls: bigint } | SwiftMembers;

/** What a class of Swift's has that Objective-C does not know of. `target` is
 *  an object, or the class for a static member; `above` is the class whose own
 *  member it is to be, as `super` says, or 0. */
export interface SwiftMembers {
  /** The class's name in Swift. */
  readonly name: string;
  /** Whether what Objective-C knows of it is there as well. */
  readonly isObjC: boolean;
  /** A new object of the class itself, with a reference, or 0. */
  make(args: unknown[]): bigint;
  /** The class, or null for a generic one, which is a class for each type. */
  type(): bigint | null;
  /** What a class that `cls` is or inherits from declares. */
  find(cls: bigint, name: string, isStatic: boolean): SwiftMember | null;
  /** `isLent`: the object may be going, and no reference to it can be kept. */
  get(target: bigint, name: string, isStatic: boolean, above: bigint, isLent?: boolean): unknown;
  /** False if there is nothing to assign. */
  set(
    target: bigint,
    name: string,
    value: unknown,
    isStatic: boolean,
    above: bigint,
    isLent?: boolean,
  ): boolean;
}

export interface SwiftMember {
  readonly isProperty: boolean;
  readonly isMethod: boolean;
  /** Why it cannot be overridden. */
  readonly closed: string | null;
  /** What to put in a class that extends `cls`, for a member that `written`
   *  has. One that it has not is what `get` and `set` lead to. */
  implement(
    cls: bigint,
    written: { readonly get?: SwiftBody; readonly set?: SwiftBody; readonly call?: SwiftBody },
  ): readonly { readonly slot: number; readonly code: bigint }[];
}

/** A member written in TypeScript: `self` is the object, or the class. */
export type SwiftBody = (self: bigint, args: readonly unknown[]) => unknown;
const bases = new WeakMap<object, Base>();

/** The two halves of an object. */
interface Halves {
  readonly address: bigint;
  /** What the first of its classes in TypeScript extends. */
  readonly above: bigint;
  readonly ownership: WrapperOwnership;
  readonly object: WeakRef<object>;
  /** Keeps the TypeScript half while Objective-C may have the other. */
  held: object | null;
  /** How many more references TypeScript has taken with `retain`. */
  retained: number;
}
const halvesOf = new WeakMap<object, Halves>();
const live = new Map<bigint, Halves>();

/** How many objects of classes written in TypeScript there are. For tests. */
export const liveObjectCount = (): number => live.size;

// ── How long an object lives ───────────────────────────────────────
//
// The TypeScript half has a reference to the other, and is kept as long as
// anyone else has one too: a view in a window has its fields, whether or not
// TypeScript remembers it. If each simply kept the other, neither would go.
//
// Objective-C can only get a reference to an object that TypeScript alone has
// when TypeScript passes it on, which starts by asking for its address. So
// asking holds the TypeScript half, and after a collection those are let go
// whose only reference is ours. If the next one takes the TypeScript half, the
// reference goes with it.

const gone = new FinalizationRegistry<Halves>((halves) => {
  if (isExiting()) return;
  // Objective-C may call it once more while it goes: its entry says that the
  // TypeScript half is not there.
  // What it autoreleases as it goes, its subviews for one, goes too.
  if (halves.ownership.state === "owned")
    autoreleasepool(() => {
      objc.objc_release(halves.address);
    });
  if (live.get(halves.address) === halves) live.delete(halves.address);
});

let isWatching = false;
const collected = new FinalizationRegistry<null>(() => {
  isWatching = false;
  const count = selector("retainCount");
  for (const halves of live.values()) {
    if (halves.held === null) continue;
    // An initializer has it, which may be about to free it.
    if (halves.ownership.state === "consumed") watch();
    else if (message(halves.address, count) === 1n) halves.held = null;
    else watch();
  }
});

/** Look again after the next collection. */
function watch(): void {
  if (isWatching) return;
  isWatching = true;
  collected.register({}, null);
}

function hold(halves: Halves, object: object): void {
  halves.held = object;
  watch();
}

// ── Objects ────────────────────────────────────────────────────────

/** What the constructor that runs next is for: an object that is there. */
let waiting: {
  readonly made: JSClass;
  readonly address: bigint;
  readonly state: WrapperOwnership["state"];
} | null = null;

/** The TypeScript half of an object, by the constructor of its class. */
function construct(made: JSClass, address: bigint, state: WrapperOwnership["state"]): object {
  waiting = { made, address, state };
  try {
    return Reflect.construct(made, []) as object;
  } finally {
    waiting = null;
  }
}

function join(
  made: JSClass,
  address: bigint,
  above: bigint,
  state: WrapperOwnership["state"],
): object {
  const object = Object.create(made.prototype as object) as object;
  const weak = new WeakRef(object);
  const lost = (): void => {
    halves.ownership.state = "released";
    halves.held = null;
    if (live.get(address) === halves) live.delete(address);
  };
  const halves: Halves = {
    address,
    above,
    ownership: { ptr: address, state, self: () => weak.deref(), lost },
    object: weak,
    held: null,
    retained: 0,
  };
  halvesOf.set(object, halves);
  live.set(address, halves);
  gone.register(object, halves);
  hold(halves, object);
  return object;
}

/** What runs when a constructor in TypeScript reaches the class it extends. */
function constructBase(proxy: object, args: unknown[], target: JSClass): object {
  if (waiting?.made === target) {
    const { address, state } = waiting;
    waiting = null;
    return join(target, address, topOf(objc.object_getClass(address) as bigint), state);
  }
  const object = makeNew(bases.get(proxy)!, args, target);
  // The fields are added when this has returned.
  if (!checked.has(target)) queueMicrotask(() => checkFields(target, object));
  return object;
}

/** `new Canvas()`. */
function makeNew(base: Base, args: unknown[], target: JSClass): object {
  if ("make" in base) {
    const address = base.make(args);
    if (address === 0n)
      throw new Error(`${target.name} could not be made: its initializer gave nil`);
    const above = objc.object_getClass(address) as bigint;
    // As Key-Value Observing does it: an object of the subclass has nothing
    // more, so the class can be changed when Swift has made it.
    try {
      objc.object_setClass(address, nativeClass(target, above));
    } catch (e) {
      objc.objc_release(address);
      throw e;
    }
    return join(target, address, above, "owned");
  }
  const object = join(
    target,
    message(nativeClass(target, base.cls), selector("alloc")) as bigint,
    base.cls,
    "uninitialized",
  );
  const made = (object as { init(): object | null }).init();
  if (made === null) throw new Error(`${target.name} could not be made: init gave nil`);
  return made;
}

/** `Cls.alloc()`: the fields are there before the initializer runs, as Swift's are. */
function allocate(made: JSClass): object {
  const object = construct(
    made,
    message(nativeClass(made), selector("alloc")) as bigint,
    "uninitialized",
  );
  checkFields(made, object);
  return object;
}

const checked = new WeakSet<JSClass>();

/** A field is the object's own, and would hide what it is called like. */
function checkFields(made: JSClass, object: object): void {
  if (checked.has(made)) return;
  checked.add(made);
  const { above } = halvesOf.get(object)!;
  const base = baseOf(made);
  const swift = "make" in base ? base : null;
  const isObjC = swift === null || swift.isObjC;
  const name = Object.keys(object)
    .find((field) => (isObjC && isMember(above, field, false)) || swift?.find(above, field, false));
  if (name === undefined) return;
  checked.delete(made);
  const isDeclaredThere = isObjC && isMember(above, name, false);
  const isProperty = isDeclaredThere
    ? memberOf(above, name, false, selectorCandidates(name, false)).kind === "property"
    : swift!.find(above, name, false)!.isProperty;
  throw new TypeError(
    `'${name}' is a ${isProperty ? "property" : "method"} of ${isDeclaredThere ? nameOf(above) : swift!.name}, which a field of ${made.name} would hide: ` +
      (isProperty
        ? `override it with 'get ${name}()', or set it once the object is made`
        : "write a method to override it"),
  );
}

/** The object for an address, or null if its class is not written in TypeScript
 *  or its TypeScript half is gone. */
function objectAt(address: bigint): object | null {
  const halves = live.get(address);
  if (halves) {
    const object = halves.held ?? halves.object.deref() ?? null;
    if (object !== null) hold(halves, object);
    return object;
  }
  const made = writtenClass(objc.object_getClass(address) as bigint);
  if (made === null) return null;
  // Objective-C made it. One that is being deallocated can no longer be kept.
  const weak = new BigUint64Array(1);
  const isThere = objc.objc_initWeakOrNil(weak, address) !== 0n;
  objc.objc_destroyWeak(weak);
  if (!isThere) return null;
  return construct(made, objc.objc_retain(address) as bigint, "owned");
}

// ── Classes ────────────────────────────────────────────────────────

/** For each class in TypeScript, Objective-C's, by what it extends there: one
 *  that extends a generic class of Swift's has several. */
const nativeClasses = new Map<JSClass, Map<bigint, bigint>>();
const writtenClasses = new Map<bigint, JSClass>();
/** By the class of an object, which can also be one that Key-Value Observing
 *  made of ours. */
const lookedUp = new Map<bigint, JSClass | null>();

function writtenClass(cls: bigint): JSClass | null {
  let known = lookedUp.get(cls);
  if (known === undefined) {
    const above = superclassOf(cls);
    lookedUp.set(
      cls,
      (known = writtenClasses.get(cls) ?? (above === 0n ? null : writtenClass(above))),
    );
  }
  return known;
}

/** The first class above that is not written in TypeScript. */
function topOf(cls: bigint): bigint {
  let above = cls;
  while (writtenClass(above) !== null) above = superclassOf(above);
  return above;
}

function baseOf(made: object): Base {
  for (let at: object | null = made; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const base = bases.get(at);
    if (base) return base;
  }
  throw new TypeError("not a class that extends one of Objective-C's or Swift's");
}

/** Objective-C's class for one in TypeScript, made when it is first needed. */
export function nativeClass(made: JSClass, top?: bigint): bigint {
  if (top === undefined) {
    const base = baseOf(made);
    const found = "make" in base ? base.type() : base.cls;
    if (found === null)
      throw new TypeError(
        `${made.name} extends a generic class, ${(base as SwiftMembers).name}, and is a class for each of its types: there is none until there is an object`,
      );
    top = found;
  }
  const known = nativeClasses
    .get(made)
    ?.get(top);
  if (known !== undefined) return known;
  const parent = Object.getPrototypeOf(made) as JSClass;
  const superclass = bases.has(parent) ? top : nativeClass(parent, top);
  const added = [...overrides(made, superclass, false), ...overrides(made, superclass, true)];

  // A name is for one class in the whole program.
  let name = `TSwift.${made.name || "Class"}`;
  for (let i = 2; objc.objc_getClass(cstr(name)) !== 0n; i++)
    name = `TSwift.${made.name || "Class"}_${i}`;
  const cls = objc.objc_allocateClassPair(superclass, cstr(name), 0n) as bigint;
  if (cls === 0n)
    throw new Error(`Objective-C did not make a class of ${nameOf(superclass)} for ${made.name}`);
  for (const add of added) add(cls);
  objc.objc_registerClassPair(cls);
  if (!nativeClasses.has(made)) nativeClasses.set(made, new Map());
  nativeClasses
    .get(made)!
    .set(top, cls);
  writtenClasses.set(cls, made);
  lookedUp.set(cls, made);
  setSubclassLookup(objectAt);
  return cls;
}

// ── What a class overrides ─────────────────────────────────────────

let read: MethodTable | null = null;
const table = (): MethodTable =>
  (read ??= JSON.parse(
    (require("../../generated/objc/_methods") as typeof Generated).methods,
  ) as MethodTable);
const declaredBy = new Map<string, ReadonlySet<string>>();

/** Whether a header declares a method of a class or of one it inherits from.
 *  AppKit's own have many more, with names such as `cornerRadius`, and what
 *  happens to be called the same is not meant to override one. */
function isDeclared(cls: bigint, name: string, isClassMethod: boolean): boolean {
  const { classes, protocols } = table();
  const signed = `${isClassMethod ? "+" : "-"}${name}`;
  return levelNames(cls).some(({ kind, name: owner }) => {
    const key = `${kind} ${owner}`;
    let methods = declaredBy.get(key);
    if (!methods)
      declaredBy.set(
        key,
        (methods = new Set((kind === "class" ? classes : protocols)[owner]?.split(" "))),
      );
    return methods.has(signed);
  });
}

const declared = (cls: bigint, name: string, isClassMethod: boolean): string[] =>
  selectorCandidates(name, false).filter((candidate) => isDeclared(cls, candidate, isClassMethod));

const isMember = (cls: bigint, name: string, isClassMember: boolean): boolean =>
  declared(cls, name, isClassMember).length > 0;

/** What TypeScript cannot take part in: whether an object is there at all. */
const LIFETIME: ReadonlySet<string> = new Set([
  "alloc",
  "allocWithZone",
  "new",
  "load",
  "initialize",
  "dealloc",
  "finalize",
  "retain",
  "release",
  "autorelease",
  "retainCount",
  "allowsWeakReference",
  "retainWeakReference",
]);
/** What JavaScript itself gives a class, and its prototype. */
const OWN = {
  class: new Set(["length", "name", "prototype"]),
  prototype: new Set(["constructor"]),
};

type Add = (cls: bigint) => void;

/** What to add to a class for the members of `made`, and of no class above it. */
function overrides(made: JSClass, superclass: bigint, isClassMember: boolean): Add[] {
  const members = Object.getOwnPropertyDescriptors(
    isClassMember ? made : (made.prototype as object),
  ) as Record<string, PropertyDescriptor>;
  const base = baseOf(made);
  const swift = "make" in base ? base : null;
  return (
    Object.entries(members)
      .flatMap(([name, { value, get, set }]): Add[] => {
        if (OWN[isClassMember ? "class" : "prototype"].has(name)) return [];
        if (swift && !(swift.isObjC && isMember(superclass, name, isClassMember)))
          return swiftOverrides(swift, made, superclass, name, isClassMember, { value, get, set });
        const candidates = selectorCandidates(name, false);
        const fail = (why: string): never => {
          throw new TypeError(
            `'${name}' ${why} (${made.name}, which extends ${nameOf(superclass)})`,
          );
        };
        const member = memberOf(superclass, name, isClassMember, candidates);
        if (member.kind === "setter" && isDeclared(superclass, candidates[1]!, isClassMember))
          fail(`is what sets the property '${member.property}': override that`);
        const selectors = declared(superclass, name, isClassMember);
        if (selectors.length === 0) return [];
        if (LIFETIME.has(name))
          fail("cannot be overridden: an object's fields may be gone by then, or not be there yet");
        if (member.kind === "property") {
          if (!get) return fail(`is a property: override it with 'get ${name}()'`);
          return [
            override(superclass, member.getter, isClassMember, get as Callback),
            ...(set && member.setter !== null
              ? [override(superclass, member.setter, isClassMember, set as Callback)]
              : []),
          ];
        }
        if (typeof value !== "function") return fail("is a method: override it with one");
        // TypeScript has one function for `name` and `name:`, whoever calls it.
        return selectors.map((has) => override(superclass, has, isClassMember, value as Callback));
      })
  );
}

/** The same for a member that Objective-C does not know. */
function swiftOverrides(
  swift: SwiftMembers,
  made: JSClass,
  superclass: bigint,
  name: string,
  isStatic: boolean,
  { value, get, set }: PropertyDescriptor,
): Add[] {
  const member = swift.find(superclass, name, isStatic);
  if (member === null) return [];
  const fail = (why: string): never => {
    throw new TypeError(`${why} (${made.name}, which extends ${swift.name})`);
  };
  if (member.closed !== null) fail(member.closed);
  const isAccessor = get !== undefined || set !== undefined;
  if (isAccessor && !member.isProperty) fail(`'${name}' is a method: override it with one`);
  if (isAccessor ? !get : typeof value !== "function" || !member.isMethod)
    fail(
      member.isProperty
        ? `'${name}' is a property: override it with 'get ${name}()'`
        : `'${name}' is a method: override it with one`,
    );

  /** Run what is written, or what the superclass has when the object's fields
   *  are gone. */
  const body =
    (fn: Callback, otherwise: SwiftBody): SwiftBody =>
    (self, args) => {
      if (isStatic) return onClass(self, () => Reflect.apply(fn, writtenClass(self)!, args));
      const object = objectAt(self);
      return object === null ? otherwise(self, args) : Reflect.apply(fn, object, args);
    };
  const above = {
    get: (self: bigint) => swift.get(self, name, isStatic, superclass, true),
    set: (self: bigint, [assigned]: readonly unknown[]) => {
      swift.set(self, name, assigned, isStatic, superclass, true);
    },
    call: (self: bigint, args: readonly unknown[]) =>
      (swift.get(self, name, isStatic, superclass, true) as Callback)(...args),
  };
  const found = member.implement(
    superclass,
    isAccessor
      ? {
          get: body(get as Callback, above.get),
          set: set ? body(set as Callback, above.set) : undefined,
        }
      : { call: body(value as Callback, above.call) },
  );
  return found.map(({ slot, code }) => (cls) => {
    nativeWords(cls + BigInt(slot * 8), 1)[0] = code;
  });
}

/** The class that a static member written in TypeScript is running for: one of
 *  several where the class it extends is generic. */
let calledOn = 0n;

function onClass<T>(cls: bigint, run: () => T): T {
  const before = calledOn;
  calledOn = cls;
  try {
    return run();
  } finally {
    calledOn = before;
  }
}

/** The class that a static member is asked of. */
function classOf(made: JSClass): bigint {
  if (calledOn !== 0n && writtenClass(calledOn) === made) return calledOn;
  const known = [
    ...(nativeClasses
      .get(made)
      ?.values() ?? []),
  ];
  if (known.length > 1)
    throw new TypeError(
      `${made.name} is ${known.length} classes, one for each type of the class it extends: only a static method that Swift calls knows which`,
    );
  return known[0] ?? nativeClass(made);
}

/** The encoding of a method that a class has, or that a protocol lets it have. */
function encodingOf(superclass: bigint, name: string, isClassMethod: boolean): string | null {
  const method = objc.class_getInstanceMethod(
    isClassMethod ? (objc.object_getClass(superclass) as bigint) : superclass,
    selector(name),
  ) as bigint;
  if (method !== 0n) return String(objc.method_getTypeEncoding(method));
  for (const { kind, name: protocol } of levelNames(superclass)) {
    const address = kind === "protocol" ? (objc.objc_getProtocol(cstr(protocol)) as bigint) : 0n;
    if (address === 0n) continue;
    const encoding = protocolMethod(address, selector(name), isClassMethod);
    if (encoding !== null) return encoding;
  }
  return null;
}

const { symbols: descriptions } = dlopen("/usr/lib/libobjc.A.dylib", {
  protocol_copyMethodDescriptionList: { args: [u64, bool, bool, FFIType.ptr], returns: u64 },
});

function protocolMethod(protocol: bigint, wanted: bigint, isClassMethod: boolean): string | null {
  for (const isRequired of [false, true]) {
    const count = new Uint32Array(1);
    const list = descriptions.protocol_copyMethodDescriptionList(
      protocol,
      isRequired,
      !isClassMethod,
      ptr(count),
    ) as bigint;
    if (list === 0n) continue;
    // `struct objc_method_description { SEL name; char *types; }`
    const words = new BigUint64Array(
      toArrayBuffer(Number(list) as Pointer, 0, count[0]! * 16),
    ).slice();
    free(list);
    const at = words.findIndex((word, i) => i % 2 === 0 && word === wanted);
    if (at >= 0) return new CString(Number(words[at + 1]!) as Pointer).toString();
  }
  return null;
}

function override(superclass: bigint, name: string, isClassMethod: boolean, fn: Callback): Add {
  const owner = nameOf(superclass);
  const shown = `${isClassMethod ? "+" : "-"}[${owner} ${name}]`;
  const encoding = encodingOf(superclass, name, isClassMethod);
  if (encoding === null)
    throw new TypeError(
      `${shown} cannot be overridden: this system does not say what its types are`,
    );
  const signature = parseEncoding(encoding);
  const why = whyUnpassable(name, signature);
  if (why !== null) throw new TypeError(`${shown} cannot be overridden: it has ${why}`);
  const typed = (type: PassedType, at: number): PassedType =>
    type === "block"
      ? methodBlock({ owner, selector: name, classMethod: isClassMethod, paramIndex: at, encoding })
      : type;
  const isInitializer = !isClassMethod && name.startsWith("init") && givesAway(name, false);
  const run = (address: unknown, ...args: unknown[]): unknown => {
    const self = address as bigint;
    if (isClassMethod) return Reflect.apply(fn, writtenClass(self)!, args);
    const object = objectAt(self);
    // Its fields are gone, or it is going: it is what its superclass makes it.
    if (object === null) return send(self, [name], args, false, undefined, superclass);
    // An initializer is given the caller's reference, and `super.init()` takes
    // the one that the TypeScript half has.
    const { ownership } = halvesOf.get(object)!;
    if (isInitializer && ownership.state !== "owned") {
      objc.objc_retain(self);
      ownership.state = "owned";
    }
    try {
      return Reflect.apply(fn, object, args);
    } finally {
      // The caller's. What it gives back gets one of its own.
      if (isInitializer) objc.objc_release(self);
    }
  };
  const implementation = createImplementation(
    {
      args: ["pointer", ...argumentTypes(signature).map(typed)],
      result: typed(resultType(signature), RESULT),
      givesAway: givesAway(name, isClassMethod),
    },
    run,
    true,
  );
  return (cls) => {
    objc.class_addMethod(
      isClassMethod ? (objc.object_getClass(cls) as bigint) : cls,
      selector(name),
      implementation,
      ptr(cstr(encoding)),
    );
  };
}

// ── What a class in TypeScript sees of the one it extends ──────────

/** Whether a class between an object and the one it extends has `name`: then
 *  whoever asks the latter for it says `super`. */
function isWritten(from: object | null, name: string): boolean {
  for (
    let at = from;
    at !== null && !bases.has(at) && !prototypes.has(at);
    at = Object.getPrototypeOf(at) as object | null
  ) {
    if (Object.hasOwn(at, name)) return true;
  }
  return false;
}

const prototypes = new WeakSet<object>();

/** An initializer that fails frees the object, and TypeScript may still have it. */
function checkThere({ ownership }: Halves, object: object): void {
  if (ownership.state === "released")
    throw new Error(
      `this ${object.constructor.name} is gone: its initializer gave nil, or another object`,
    );
}

/** `retain` and what undoes it. The reference that the TypeScript half has is
 *  not among those that can be let go: it goes when that half does. */
function count(
  halves: Halves,
  object: object,
  name: "retain" | "release" | "autorelease",
): object | undefined {
  if (name === "retain") {
    halves.retained += 1;
    objc.objc_retain(halves.address);
  } else if (halves.retained > 0) {
    halves.retained -= 1;
    message(halves.address, selector(name));
  }
  return name === "release" ? undefined : object;
}

/** `NSView.prototype`, where what a class in TypeScript does not have is looked for. */
function prototypeOf(proxy: () => object, base: Base): object {
  const swift = "make" in base ? base : null;
  const isSwifts = (cls: bigint, name: string): boolean =>
    swift !== null && !(swift.isObjC && isMember(cls, name, false));
  const prototype: object = new Proxy(
    {},
    {
      get(_target, name, receiver: object) {
        if (name === "constructor") return proxy();
        const halves = halvesOf.get(receiver);
        if (halves === undefined || name === "then") return undefined;
        const { address, above, ownership } = halves;
        if (name === Symbol.toPrimitive || name === "toString")
          return () => `${receiver.constructor.name}<0x${address.toString(16)}>`;
        if (typeof name === "symbol") return undefined;
        checkThere(halves, receiver);
        hold(halves, receiver);
        if (name === "_ptr") return address;
        if (name === "retain" || name === "release" || name === "autorelease")
          return () => count(halves, receiver, name);
        if (name === "_owned") return ownership.state === "owned";
        // Not kept: it has a reference, and the object would never go.
        if (name === "_swiftValue") return swiftBridge.valueOf?.(address);
        const from = isWritten(Object.getPrototypeOf(receiver) as object, name) ? above : 0n;
        const found = isSwifts(above, name) ? swift!.get(address, name, false, from) : undefined;
        return found !== undefined || swift?.isObjC === false
          ? found
          : readMember(address, name, false, ownership, from);
      },
      set(_target, name, value, receiver: object) {
        const halves = halvesOf.get(receiver);
        const own = (): boolean =>
          Reflect.defineProperty(receiver, name, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        if (halves === undefined || typeof name === "symbol") return own();
        const from = isWritten(Object.getPrototypeOf(receiver) as object, name) ? halves.above : 0n;
        if (isSwifts(halves.above, name)) {
          const member = swift!.find(halves.above, name, false);
          if (member === null) return own();
          checkThere(halves, receiver);
          hold(halves, receiver);
          if (!swift!.set(halves.address, name, value, false, from))
            throw new TypeError(
              `'${name}' of ${swift!.name} is ${member.isProperty ? "read-only" : "not a property"}`,
            );
          return true;
        }
        if (!isMember(halves.above, name, false)) return own();
        checkThere(halves, receiver);
        hold(halves, receiver);
        return setProperty(halves.address, name, value, false, from);
      },
      has: (target, name) => name === "_ptr" || name in target,
    },
  );
  prototypes.add(prototype);
  return prototype;
}

/** Makes `proxy` one that a class can extend. Its traps ask for what a class
 *  that does so sees (`receiver` is not the proxy then). */
export interface Extensible {
  prototype(): object;
  construct(args: unknown[], target: JSClass): object;
  get(receiver: JSClass, name: string | symbol): unknown;
  set(receiver: JSClass, name: string | symbol, value: unknown): boolean;
}

export function extensible(proxy: () => object, base: Base): Extensible {
  let prototype: object | null = null;
  const known = (): void => {
    if (!bases.has(proxy())) bases.set(proxy(), base);
  };
  return {
    prototype() {
      known();
      return (prototype ??= prototypeOf(proxy, base));
    },
    construct(args, target) {
      known();
      return constructBase(proxy(), args, target);
    },
    get(receiver, name) {
      known();
      if (typeof name === "symbol" || name === "then") return undefined;
      switch (name) {
        case "prototype":
          return this.prototype();
        case "_ptr":
          return classOf(receiver);
        case "_className":
          return nameOf(classOf(receiver));
        case "metadata":
          return swiftBridge.typeOf?.(classOf(receiver));
        case "_swiftValue":
          return undefined;
        case "wrap":
          return (object: bigint | { readonly _ptr: bigint }, ownership?: "retained") => {
            const address = typeof object === "bigint" ? object : object._ptr;
            return address === 0n ? null : wrapped(receiver, address, ownership === "retained");
          };
        default:
          break;
      }
      const cls = classOf(receiver);
      const from = isWritten(receiver, name) ? topOf(cls) : 0n;
      if ("make" in base && !(base.isObjC && isMember(cls, name, true))) {
        const found = base.get(cls, name, true, from);
        // Swift's initializers make its objects.
        if (found !== undefined || !base.isObjC) return found;
      }
      switch (name) {
        case "alloc":
        case "allocWithZone":
          return () => allocate(receiver);
        case "new":
          return () => (allocate(receiver) as { init(): object | null }).init();
        default:
          return readMember(cls, name, true, undefined, from);
      }
    },
    set(receiver, name, value) {
      known();
      const own = (): boolean =>
        Reflect.defineProperty(receiver, name, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      if (typeof name === "symbol") return own();
      if ("make" in base) {
        // A generic class has no static members of its own until it has a type.
        const cls = nativeClasses.has(receiver) || base.type() !== null ? classOf(receiver) : 0n;
        if (cls === 0n || base.find(cls, name, true) === null) return own();
        return base.set(cls, name, value, true, isWritten(receiver, name) ? topOf(cls) : 0n);
      }
      if (!isMember(base.cls, name, true)) return own();
      return setProperty(
        nativeClass(receiver),
        name,
        value,
        true,
        isWritten(receiver, name) ? base.cls : 0n,
      );
    },
  };
}

/** Makes `asObjC(Class, NSView)`: a class of Swift's to extend that has what
 *  Objective-C knows of it, too. */
export function swiftClass(members: SwiftMembers): object {
  const proxy: object = new Proxy(
    function () {
      /* constructed below */
    },
    {
      construct: (_target, args: unknown[], target) =>
        target === proxy
          ? wrapInstance(members.make(args), true)!
          : traps.construct(args, target as JSClass),
      get(_target, name, receiver: unknown) {
        if (receiver !== proxy) return traps.get(receiver as JSClass, name);
        return name === "prototype" ? traps.prototype() : undefined;
      },
      set: (_target, name, value, receiver: unknown) =>
        receiver !== proxy && traps.set(receiver as JSClass, name, value),
    },
  );
  const traps = extensible(() => proxy, members);
  return proxy;
}

/** The TypeScript object for one that Swift has, if its class is written in
 *  TypeScript. */
export const writtenObject = (address: bigint): object | null =>
  writtenClasses.size === 0 || address === 0n ? null : objectAt(address);

function wrapped(made: JSClass, address: bigint, isRetained: boolean): object {
  const base = baseOf(made);
  if (!("make" in base) || base.type() !== null) nativeClass(made);
  const object = objectAt(address);
  if (object === null || !(object instanceof made))
    throw new TypeError(
      `the object is ${nameOf(objc.object_getClass(address) as bigint)}, and not one of ${made.name}`,
    );
  if (isRetained) objc.objc_release(address);
  return object;
}
