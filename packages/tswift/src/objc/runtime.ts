/**
 * Generic ObjC runtime — Proxy-based dispatch.
 *
 * Makes ANY ObjC class callable from TypeScript via Proxy:
 *   objc.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(rect, 15, 2, false)
 *
 * Uses objc_msgSend for all calls. Selector mapping: underscores → colons.
 * Type encodings parsed from method_getTypeEncoding to build correct CFunction signatures.
 */

import { nativeLibrary } from "../native-library";
import {
  CString,
  dlopen,
  FFIType,
  CFunction,
  JSCallback,
  ptr,
  toArrayBuffer,
  type Pointer,
} from "bun:ffi";
import {
  argumentTypes,
  parseEncoding,
  resultType,
  whyUnpassable,
  type ObjCSignature,
} from "./encoding";
import { callC, fromBytes, returnsInMemory } from "./c-abi";
import { keepAlive } from "../runtime/native-bytes";
import type { Callback } from "./callback";
import { givesAway, memberOf } from "./members";
import type * as BlockTypes from "./block";
import type { SwiftValue } from "../value";
import type * as Subclass from "./subclass";

function cstr(s: string): Buffer {
  return Buffer.from(s + "\0");
}

// ─── ObjC runtime functions ──────────────────────────────────────

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  sel_registerName: { args: [FFIType.cstring], returns: FFIType.u64 },
  class_getInstanceMethod: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  class_getClassMethod: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  method_getTypeEncoding: { args: [FFIType.u64], returns: FFIType.u64 },
  method_getImplementation: { args: [FFIType.u64], returns: FFIType.u64 },
  object_getClass: { args: [FFIType.u64], returns: FFIType.u64 },
  class_getName: { args: [FFIType.u64], returns: FFIType.cstring },
  class_getSuperclass: { args: [FFIType.u64], returns: FFIType.u64 },
  // Cocoa MM: autoreleased returns must be retained by the JS wrapper, else
  // they expire when the autorelease pool drains and the JS proxy holds a
  // dangling pointer.
  objc_retain: { args: [FFIType.u64], returns: FFIType.u64 },
  // Uncaught NSException handler — fires before objc_terminate aborts
  // the process. Lets us print the exception name + reason to stderr
  // so callers see WHY the process exited (e.g. SKPurchaseIntent's
  // "Use of unimplemented initializer") instead of an opaque SIGABRT.
  objc_setUncaughtExceptionHandler: { args: [FFIType.ptr], returns: FFIType.ptr },
});

// Read a UTF-8 NSString into a JS string. Used by the uncaught
// exception handler to surface NSException name + reason.
function _readNSString(nsString: bigint): string {
  if (nsString === 0n) return "";
  const utf8SelPtr = libobjc.symbols.sel_registerName(cstr("UTF8String"));
  const _msg = CFunction({
    ptr: objcMsgSendAddr as Pointer,
    args: [FFIType.u64, FFIType.u64],
    returns: FFIType.u64,
  });
  const cstrPtr = _msg(nsString, utf8SelPtr) as bigint;
  if (cstrPtr === 0n) return "";
  const buf = new Uint8Array(toArrayBuffer(Number(cstrPtr) as Pointer, 0, 4096));
  let end = buf.indexOf(0);
  if (end === -1) end = 4096;
  return new TextDecoder().decode(buf.subarray(0, end));
}

// Install ONCE at module load. KNOWN LIMITATION: on the modern
// 64-bit ObjC ABI, NSException is implemented as a C++ exception.
// Bun's zig runtime catches C++ exceptions that unwind through it
// and panics with "A C++ exception occurred" BEFORE objc_terminate
// fires the uncaught-exception handler — so this handler typically
// does NOT run on Bun for raise:format:-style exceptions originating
// from -[Class init] etc. The install is kept for two reasons:
// (1) paths that route through objc_terminate directly may
// still hit it, (2) it's harmless and self-documenting if the Bun
// runtime ever gains C++-exception passthrough. `objcMsgSafe` does
// catch one.
const _uncaughtHandler = new JSCallback(
  (nsException: bigint) => {
    try {
      const nameSel = libobjc.symbols.sel_registerName(cstr("name"));
      const reasonSel = libobjc.symbols.sel_registerName(cstr("reason"));
      const _msg = CFunction({
        ptr: objcMsgSendAddr as Pointer,
        args: [FFIType.u64, FFIType.u64],
        returns: FFIType.u64,
      });
      const namePtr = _msg(nsException, nameSel) as bigint;
      const reasonPtr = _msg(nsException, reasonSel) as bigint;
      const name = _readNSString(namePtr);
      const reason = _readNSString(reasonPtr);
      process.stderr.write(`\n[ObjC NSException] ${name}: ${reason}\n`);
    } catch {
      // The handler runs during unwind; if anything in our diagnostic
      // path throws, we just abort silently rather than recurse.
    }
  },
  {
    args: [FFIType.u64],
    returns: FFIType.void,
  },
);
libobjc.symbols.objc_setUncaughtExceptionHandler(_uncaughtHandler.ptr);

// Get objc_msgSend address via dlsym for use with CFunction
const _libdl = dlopen("libdl.dylib", {
  dlsym: { args: [FFIType.u64, FFIType.cstring], returns: FFIType.u64 },
});
const objcMsgSendAddr = Number(_libdl.symbols.dlsym(BigInt(-2), cstr("objc_msgSend")) as bigint);
/** There is none on arm64. */
const objcMsgSendStretAddr = Number(
  _libdl.symbols.dlsym(BigInt(-2), cstr("objc_msgSend_stret")) as bigint,
);

/** What `[super …]` calls, with an `objc_super` in place of the object. */
const objcMsgSendSuperAddr = Number(
  _libdl.symbols.dlsym(BigInt(-2), cstr("objc_msgSendSuper")) as bigint,
);
const objcMsgSendSuperStretAddr = Number(
  _libdl.symbols.dlsym(BigInt(-2), cstr("objc_msgSendSuper_stret")) as bigint,
);

function getClass(name: string): bigint {
  return libobjc.symbols.objc_getClass(cstr(name)) as bigint;
}

function sel(name: string): bigint {
  return libobjc.symbols.sel_registerName(cstr(name)) as bigint;
}

// ─── Type encoding → FFIType mapping ────────────────────────────

type FFIArgType = FFIType;
type MsgSendFn = (...args: unknown[]) => unknown;

// ObjC instance/class proxies dispatch methods dynamically via objc_msgSend.
// Every property access that isn't a reserved field returns a callable method.
// ObjC proxies dispatch any method via objc_msgSend. Property access returns
// a `DynamicMethod` — a value that is both a callable (returning another
// DynamicMethod) and a bigint (for the `_ptr` sigil field used in equality
// checks). This lets `obj.alloc().init()._ptr === 0n` typecheck without `any`.
// Any property access on an ObjC proxy yields a value that is callable (as a
// method), chainable (as another proxy), comparable as a bigint pointer, and
// usable as a string/boolean sigil — whichever the caller needs at that site.
// The intersection return type picks up call + index signatures from the
// function/method part, while letting `_ptr === 0n` typecheck.
// An ObjC proxy is callable (as a method) and indexable (to look up further
// methods), with sigil fields for pointer introspection. We model this as an
// intersection: a callable/indexable DynamicMethod plus an explicit ObjCSigils
// interface. Intersecting sigils with Record bypasses TS's usual requirement
// that explicit props conform to the index signature.
interface ObjCSigils {
  readonly _ptr: bigint;
  readonly _owned: boolean;
  readonly _className: string;
}
// The index signature is restricted via a template literal to keys that start
// with a letter — this excludes the sigil fields (`_ptr`, `_owned`,
// `_className`) so they resolve through the explicit ObjCSigils members with
// their proper `bigint`/`boolean`/`string` types.
type NonSigilKey =
  `${"a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m" | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z" | "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M" | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U" | "V" | "W" | "X" | "Y" | "Z"}${string}`;
export interface DynamicMethod extends ObjCSigils {
  (...args: unknown[]): DynamicMethod;
  readonly [key: NonSigilKey]: DynamicMethod;
}
type ObjCInstance = DynamicMethod;
export type ObjCClass = DynamicMethod;
// The top-level runtime Proxy. Property access resolves to an ObjCClass or a
// low-level helper attached via Object.assign in objc/index.ts (cls, sel, ...).
export interface ObjCLowLevel {
  import(name: string): void;
  cls(name: string): bigint;
  sel(name: string): bigint;
  msg0(obj: bigint, selName: string): bigint;
  msg1u(obj: bigint, selName: string, arg: bigint): bigint;
  msg1i(obj: bigint, selName: string, arg: number): bigint;
  msgI32(obj: bigint, selName: string): number;
  msgF64(obj: bigint, selName: string): number;
  nsString(s: string): bigint;
  /** Read a UTF-8 NSString into a JS string. Returns "" for nil. */
  readNSString(nsString: bigint): string;
  getIMP(clsPtr: bigint, selPtr: bigint): number;
}
// The runtime is a Proxy: dynamic property access resolves to an ObjCClass,
// while low-level helpers are installed as own properties via Object.assign.
// The intersection with Record<string, ObjCClass> lets TS type any unknown
// property access as an ObjCClass without losing the typed helpers.
export type ObjCRuntime = ObjCLowLevel & Record<string, ObjCClass>;

function typeToFFI(t: string): FFIArgType {
  switch (t) {
    case "void":
      return FFIType.void;
    case "object":
    case "class":
    case "selector":
    case "pointer":
    case "block":
      return FFIType.u64;
    case "int8":
      return FFIType.i8;
    case "uint8":
      return FFIType.u8;
    case "int16":
      return FFIType.i16;
    case "uint16":
      return FFIType.u16;
    case "int32":
      return FFIType.i32;
    case "uint32":
      return FFIType.u32;
    case "int64":
      return FFIType.i64;
    case "uint64":
      return FFIType.u64;
    case "float":
      return FFIType.f32;
    case "double":
      return FFIType.f64;
    case "bool":
      return FFIType.bool;
    case "cstring":
      return FFIType.cstring;
    default:
      // Structs like CGRect — pass as pointer for now
      return FFIType.u64;
  }
}

/** The value a `nil` / omitted argument lowers to for a given encoded
 * parameter type. Mirrors `typeToFFI`: bun:ffi checks the JS value against
 * the declared FFI type, so 64-bit slots need a bigint, `bool` needs a
 * boolean, and everything else needs a number. */
function zeroValueFor(t: string): bigint | boolean | number {
  switch (typeToFFI(t)) {
    case FFIType.u64:
    case FFIType.i64:
      return 0n;
    case FFIType.bool:
      return false;
    default:
      return 0;
  }
}

// ─── Method resolution and calling ──────────────────────────────

/** Convert JS method name to ObjC selector: underscores → colons.
 *
 * Undoes `selectorToTSName` in names.ts, which
 * does `sel.replace(/:/g, "_").replace(/_$/, "")` — stripping a single
 * trailing underscore. So for the reverse direction:
 *   - `locationManager_didUpdateLocations` → `locationManager:didUpdateLocations:`
 *     (each `_` → `:`, plus a trailing `:` because the original selector
 *     ended in a colon and the trailing underscore got stripped).
 *   - `setCoordinate` → ambiguous: could be `setCoordinate` (0-arg) or
 *     `setCoordinate:` (1-arg setter). Resolved at lookup time by probing.
 *
 * Returns the canonical "with trailing colon" form for any JS name that
 * looks like it has args (contains `_` OR is followed by an arg). The
 * caller (`send`) tries both candidates if needed. */
export function selectorCandidates(name: string, hasArgs: boolean): string[] {
  if (name.includes("_")) {
    // Primary: every `_` → `:`, trailing `:`. Fallback: no trailing `:`
    // (matches the rare selector that ends with a name segment, not a colon).
    const colonized = name.replace(/_/g, ":");
    return [`${colonized}:`, colonized];
  }
  return hasArgs ? [`${name}:`, name] : [name, `${name}:`];
}

const readCString = (p: bigint): string =>
  p === 0n ? "" : new CString(Number(p) as Pointer).toString();

/** Get method type encoding for a selector on a class */
function getMethodEncoding(cls: bigint, selPtr: bigint, isClassMethod: boolean): string | null {
  const method = isClassMethod
    ? (libobjc.symbols.class_getClassMethod(cls, selPtr) as bigint)
    : (libobjc.symbols.class_getInstanceMethod(cls, selPtr) as bigint);
  if (method === 0n) return null;
  const enc = libobjc.symbols.method_getTypeEncoding(method) as bigint;
  if (enc === 0n) return null;
  return readCString(enc);
}

/** The function that sends a message whose arguments and result are scalars. */
function buildMsgSend(sig: ObjCSignature, address: number): MsgSendFn {
  // bun:ffi says nothing of what a CFunction takes.
  return CFunction({
    ptr: address as Pointer,
    args: [FFIType.u64, FFIType.u64, ...sig.args.map(typeToFFI)],
    returns: typeToFFI(sig.returnType),
  }) as unknown as MsgSendFn;
}

/** Send a message that takes or gives a struct, which bun:ffi cannot. */
function sendStructs(
  target: bigint,
  selector: bigint,
  sig: ObjCSignature,
  args: readonly unknown[],
  toSuper: boolean,
): unknown {
  const type = resultType(sig);
  // Intel has another function for a result in memory.
  const inMemory = returnsInMemory(type) && process.arch !== "arm64";
  const address = toSuper
    ? inMemory
      ? objcMsgSendSuperStretAddr
      : objcMsgSendSuperAddr
    : inMemory
      ? objcMsgSendStretAddr
      : objcMsgSendAddr;
  const result = callC(BigInt(address), [target, selector], argumentTypes(sig), type, args);
  if (type === "void") return undefined;
  const value = fromBytes(type, result);
  return type === "cstring" ? textAt(value as bigint) : value;
}

const textAt = (address: bigint): string | null => (address === 0n ? null : readCString(address));

// ─── Caches ─────────────────────────────────────────────────────

const msgSendCache = new Map<string, MsgSendFn>();
const msgSendSuperCache = new Map<string, MsgSendFn>();

// ─── Proxy wrappers ─────────────────────────────────────────────

// ─── Memory management ──────────────────────────────────────────
//
// ObjC objects returned from owning methods (alloc, new, copy, init)
// are released automatically when the JS proxy is garbage-collected.

const releaseSel = sel("release");
const releaseFn = CFunction({
  ptr: objcMsgSendAddr as Pointer,
  args: [FFIType.u64, FFIType.u64],
  returns: FFIType.void,
});

// Process-exit gate. JSC fires FinalizationRegistry callbacks on the
// JS main thread while torn-down framework state is being dismantled
// — e.g. `-[MKMapView dealloc]` reads `[x0+0x238]` (an internal
// observer/delegate slot) that's already been dropped by AppKit/MapKit
// teardown, so the release crashes at a stale `objc_msgSend` callee.
// Any release-on-exit is also redundant: the OS reclaims the entire
// process address space, including every ObjC heap object, in
// microseconds. Skipping in-process release at exit is correct and
// avoids the ordering hazard entirely.
let objcShutdown = false;
process.on("exit", () => {
  objcShutdown = true;
});
process.on("beforeExit", () => {
  objcShutdown = true;
});

/**
 * What one wrapper owns. Kept per WRAPPER, never per address: two wrappers of
 * one address are routine (`-[NSBundle initWithPath:]` frees the fresh
 * `+alloc` instance and returns a cached bundle, and the next `+alloc` reuses
 * the freed address), and a set keyed by pointer cannot tell them apart — it
 * let one of two alloc wrappers release memory that no longer held an object.
 *
 *   owned          holds a +1; the finalizer releases it
 *   uninitialized  a `+alloc` result no `-init…` has been sent to. Releasing
 *                  one can crash inside `dealloc` for classes whose dealloc
 *                  reads ivars the designated initializer sets
 *                  (`-[MKMapView dealloc]` follows `[self+0x238]`); Apple's
 *                  docs call it a "raw uninitialized instance". Its +1 is
 *                  leaked rather than risked.
 *   consumed       an `+alloc` result handed to `-init…`, which took its +1
 *   released       the caller sent `release` through the wrapper
 */
export interface WrapperOwnership {
  readonly ptr: bigint;
  /** The object, where there can be only one: of a class in TypeScript. */
  readonly self?: () => object | undefined;
  /** Called when an initializer has taken the object and not given it back. */
  readonly lost?: () => void;
  state: "owned" | "uninitialized" | "consumed" | "released";
}

/** The object, with one more reference. */
export const retain = (object: bigint): bigint => libobjc.symbols.objc_retain(object) as bigint;

export const isExiting = (): boolean => objcShutdown;

const Release = new FinalizationRegistry((rec: WrapperOwnership) => {
  if (objcShutdown) return;
  if (rec.state !== "owned") return;
  releaseFn(rec.ptr, releaseSel);
});

/** Makes an object the Swift value it also is, and a class the Swift type. The
 *  Swift layer sets both. */
export const swiftBridge: {
  valueOf: ((object: bigint) => SwiftValue) | null;
  typeOf: ((cls: bigint) => bigint) | null;
} = { valueOf: null, typeOf: null };

/** Finds the object that a class in TypeScript has for an address, once there
 *  is such a class (`subclass.ts`). */
let subclassLookup: ((address: bigint) => object | null) | null = null;
export function setSubclassLookup(lookup: (address: bigint) => object | null): void {
  subclassLookup = lookup;
}

/** Wrap a raw ObjC pointer into a Proxy that dispatches method calls.
 *
 * `owned=true`  → caller already holds +1 (alloc / new / copy / init result).
 * `owned=false` → caller holds +0 (autoreleased return). We retain explicitly
 *                  so the JS proxy holds its own +1 — otherwise the autorelease
 *                  pool drains and the JS-side pointer dangles before FR fires.
 *
 * Either way the FinalizationRegistry releases the object on JS GC. */
export function wrapInstance(
  p: bigint,
  owned: boolean,
  uninitialized = false,
): ObjCInstance | null {
  if (p === 0n) return null;
  const written = subclassLookup?.(p) ?? null;
  if (written !== null) {
    // It has a reference already.
    if (owned) releaseFn(p, releaseSel);
    // Its members are found as a wrapper's are — canonical Proxy return cast.
    return written as unknown as ObjCInstance;
  }
  if (!owned) {
    libobjc.symbols.objc_retain(p);
  }
  let swiftValue: SwiftValue | undefined;
  const rec: WrapperOwnership = { ptr: p, state: uninitialized ? "uninitialized" : "owned" };

  const proxy: ObjCInstance = new Proxy({} as ObjCInstance, {
    get(_target, prop: string) {
      if (prop === "_ptr") return p;
      if (prop === "_owned") return owned;
      if (prop === "_swiftValue") return (swiftValue ??= swiftBridge.valueOf?.(p));
      // A promise can hold an object: it is not a promise itself.
      if (prop === "then") return undefined;
      if (prop === "retain")
        return () => {
          const fn = CFunction({
            ptr: objcMsgSendAddr as Pointer,
            args: [FFIType.u64, FFIType.u64],
            returns: FFIType.u64,
          });
          fn(p, sel("retain"));
          owned = true;
          if (rec.state === "released") rec.state = "owned";
          return proxy;
        };
      if (prop === "release")
        return () => {
          const fn = CFunction({
            ptr: objcMsgSendAddr as Pointer,
            args: [FFIType.u64, FFIType.u64],
            returns: FFIType.void,
          });
          fn(p, sel("release"));
          owned = false;
          rec.state = "released";
        };
      // `prop` here is `string | symbol`; comparing to a symbol literal needs
      // narrowing through unknown to satisfy strictNullChecks.
      if (prop === "toString" || (prop as unknown as symbol) === Symbol.toPrimitive) {
        return () => `ObjC<0x${p.toString(16)}>`;
      }
      if (typeof prop === "symbol") return undefined;

      return readMember(p, prop, false, rec);
    },
    set: (_target, prop, value) => setProperty(p, prop, value, false),
  }) as ObjCInstance;

  // Both owned and explicitly-retained autoreleased paths end up at +1.
  Release.register(proxy, rec);

  return proxy;
}

/** Wrap a class pointer for static method dispatch */
/** The object to pass for a value: nil for null, an NSString for a string. */
export function objectPointer(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === "string") {
    // wrapClass() returns the generic ObjCClass DynamicMethod surface;
    // narrow to the specific +stringWithUTF8String_ signature for clarity.
    const nsString = wrapClass(getClass("NSString"), "NSString") as unknown as {
      stringWithUTF8String_(s: Buffer): ObjCInstance;
    };
    return nsString.stringWithUTF8String_(cstr(value))._ptr;
  }
  const object =
    typeof value === "object" || typeof value === "function"
      ? (value as { _ptr?: unknown })._ptr
      : undefined;
  if (typeof object !== "bigint")
    throw new TypeError(`${typeof value} is not an Objective-C object`);
  return object;
}

/** The block that a function stands for (`callback.ts`), or null if it is one of
 *  TypeScript's own. */
export function blockOf(fn: object): bigint | null {
  const block: unknown = Reflect.get(fn, "_ptr");
  return typeof block === "bigint" ? block : null;
}

const wrappedClasses = new Map<bigint, ObjCClass>();

function wrapClass(cls: bigint, className: string): ObjCClass {
  const known = wrappedClasses.get(cls);
  if (known) return known;
  let extended: Subclass.Extensible | null = null;
  const extensible = (): Subclass.Extensible =>
    (extended ??= (require("./subclass") as typeof Subclass).extensible(() => proxy, { cls }));
  // A function, for `class … extends` to accept it.
  const proxy: ObjCClass = new Proxy(
    function () {
      /* constructed below */
    } as unknown as ObjCClass,
    {
      has: (_target, prop) =>
        prop === "prototype" || (prop === "metadata" && swiftBridge.typeOf !== null),
      construct(_target, args: unknown[], target) {
        if (target !== proxy) return extensible().construct(args, target as Subclass.JSClass);
        return (
          proxy
            .alloc()
            .init()
        );
      },
      get(_target, prop: string, receiver: unknown) {
        if (receiver !== proxy && typeof receiver === "function")
          return extensible().get(receiver as Subclass.JSClass, prop);
        if (prop === "prototype") return extensible().prototype();
        if (prop === "new")
          return () =>
            proxy
              .alloc()
              .init();
        if (prop === "_ptr") return cls;
        if (prop === "metadata") return swiftBridge.typeOf?.(cls);
        if (prop === "_className") return className;
        if (typeof prop === "symbol" || prop === "then") return undefined;
        // `Cls.wrap(object, ownership?)`: an object with this class's methods,
        // of an address or of a wrapper that has none. Whoever has an address is
        // usually lent the object (a delegate's argument, a method's result), so
        // the wrapper keeps a reference of its own. "retained" gives it one the
        // caller owns.
        if (prop === "wrap") {
          return (
            object: bigint | { readonly _ptr: bigint },
            ownership?: "retained",
          ): ObjCInstance | null =>
            wrapInstance(
              typeof object === "bigint" ? object : object._ptr,
              ownership === "retained",
            );
        }

        return readMember(cls, prop, true);
      },
      set: (_target, prop, value, receiver: unknown) =>
        receiver === proxy
          ? setProperty(cls, prop, value, true)
          : extensible().set(receiver as Subclass.JSClass, prop, value),
    },
  ) as ObjCClass;
  wrappedClasses.set(cls, proxy);
  return proxy;
}

const classOf = (target: bigint, isClass: boolean): bigint =>
  isClass ? target : (libobjc.symbols.object_getClass(target) as bigint);

/** `object.name`: what a property is, or a function that calls the method. That
 *  of the class `above`, if there is one: `super.name`. */
export function readMember(
  target: bigint,
  name: string,
  isClass: boolean,
  ownership?: WrapperOwnership,
  above = 0n,
): unknown {
  const member = memberOf(
    above || classOf(target, isClass),
    name,
    isClass,
    selectorCandidates(name, false),
  );
  switch (member.kind) {
    case "property":
      return send(target, [member.getter], [], isClass, ownership, above);
    case "method":
      return (...args: unknown[]) =>
        send(target, selectorCandidates(name, args.length > 0), args, isClass, ownership, above);
    case "setter":
      return () => {
        throw new TypeError(
          `${name} is what sets the property '${member.property}': assign to that`,
        );
      };
    case "absent":
      return undefined;
  }
}

/** `object.name = value`. */
export function setProperty(
  target: bigint,
  name: string | symbol,
  value: unknown,
  isClass: boolean,
  above = 0n,
): true {
  const cls = above || classOf(target, isClass);
  const member =
    typeof name === "symbol" ? null : memberOf(cls, name, isClass, selectorCandidates(name, false));
  if (member?.kind !== "property" || member.setter === null) {
    const what = member?.kind === "property" ? "is read-only" : "is not a property";
    throw new TypeError(
      `'${String(name)}' of ${String(libobjc.symbols.class_getName(cls))} ${what}`,
    );
  }
  send(target, [member.setter], [value], isClass, undefined, above);
  return true;
}

/** Call the first of `selectors` that the target has, as the class `above` has
 *  it if there is one: `[super …]`. */
export function send(
  target: bigint,
  selectors: readonly string[],
  args: unknown[],
  isClassTarget: boolean,
  targetOwnership?: WrapperOwnership,
  above = 0n,
): unknown {
  // Note: `Class.alloc()` is plain `+[Class alloc]` — returns a +1
  // uninitialized instance. Callers must chain a designated initializer
  // (`.init()` for default, or `.initWith…(…)` for custom). Auto-chaining
  // alloc+init here would call `init` on an object the caller intended to
  // initialize with `initWithContentRect:…` — calling init twice is
  // undefined behavior and silently corrupts the object (e.g. NSWindow
  // ends up registered with WindowServer but with the wrong frame /
  // hidden / not composited).
  // FinalizationRegistry release of an uninitialized object is fine
  // because the caller's init returns either the same pointer (mutated
  // in place) or a new pointer; either way ARC ownership flows through.

  // Get the class for method lookup
  const cls = above || classOf(target, isClassTarget);

  let selName = "";
  let selPtr = 0n;
  let encoding: string | null = null;
  for (const candidate of selectors) {
    selPtr = sel(candidate);
    const enc = getMethodEncoding(cls, selPtr, isClassTarget);
    if (enc) {
      selName = candidate;
      encoding = enc;
      break;
    }
  }
  if (!encoding) {
    throw new Error(
      `Method not found: ${isClassTarget ? "+" : "-"}[${String(libobjc.symbols.class_getName(cls))} ${selectors.join(" or ")}]`,
    );
  }

  const sig = parseEncoding(encoding);

  const why = whyUnpassable(selName, sig);
  if (why !== null)
    throw new Error(
      `${isClassTarget ? "+" : "-"}[${String(libobjc.symbols.class_getName(cls))} ${selName}] has ${why}: ${encoding}`,
    );
  const hasStructs = sig.structArgs !== undefined || sig.structReturn !== undefined;

  // Convert JS args to FFI args
  const ffiArgs: unknown[] = [];
  const texts: Buffer[] = [];
  const blocks: BlockTypes.TypedBlock[] = [];
  for (let i = 0; i < sig.args.length && i < args.length; i++) {
    const argType = sig.args[i];
    const arg = args[i];

    if (sig.structArgs?.has(i)) {
      ffiArgs.push(arg);
      continue;
    }

    // Block params: wrap the JS function as an ObjC block whose signature was
    // RECOVERED.
    if (argType === "block" && typeof arg === "function") {
      const address = blockOf(arg);
      if (address !== null) {
        ffiArgs.push(address);
        continue;
      }
      const { createBlockForMethod } = require("./block") as typeof BlockTypes;
      const owner = (libobjc.symbols.class_getName(cls) as unknown as string | null) ?? "";
      const block = createBlockForMethod(
        { owner, selector: selName, classMethod: isClassTarget, paramIndex: i, encoding },
        arg as Callback,
      );
      ffiArgs.push(block.ptr);
      blocks.push(block);
      continue;
    }

    // nil: `-orderFront:`, `-removeObserver:` and every `sender:` argument
    // are routinely called with nil. bun:ffi will not coerce null/undefined
    // to a numeric parameter, so lower it to the zero value of the
    // parameter's own FFI type explicitly.
    if (arg === null || arg === undefined) {
      ffiArgs.push(zeroValueFor(argType));
      continue;
    }

    if ((argType === "object" || argType === "class") && typeof arg !== "bigint") {
      ffiArgs.push(objectPointer(arg));
    } else if (argType === "cstring" && typeof arg === "string") {
      const text = cstr(arg);
      texts.push(text);
      ffiArgs.push(hasStructs ? BigInt(ptr(text)) : text);
    } else if (argType === "bool") {
      ffiArgs.push(arg ? true : false);
    } else if (typeof arg === "bigint") {
      ffiArgs.push(arg);
    } else if (typeof arg === "number") {
      ffiArgs.push(arg);
    } else {
      ffiArgs.push(arg);
    }
  }

  // init methods consume the alloc result — mark the target as consumed
  // so the alloc proxy's FinalizationRegistry callback skips release.
  // Also clear the uninitialized-tracking entry for the target since
  // the init call is about to make it a properly initialized object.
  const owned = givesAway(selName, isClassTarget);
  const initialized =
    owned && !isClassTarget && selName.startsWith("init") ? targetOwnership : undefined;
  if (initialized !== undefined && initialized.state !== "released") initialized.state = "consumed";

  // `struct objc_super { id receiver; Class super_class; }`: for a method of the
  // class, that is its class's.
  const toSuper =
    above === 0n
      ? null
      : new BigUint64Array([
          target,
          isClassTarget ? (libobjc.symbols.object_getClass(above) as bigint) : above,
        ]);
  const receiver = toSuper === null ? target : BigInt(ptr(toSuper));

  let result: unknown;
  try {
    if (hasStructs) {
      result = sendStructs(receiver, selPtr, sig, ffiArgs, toSuper !== null);
    } else {
      const cache = toSuper === null ? msgSendCache : msgSendSuperCache;
      let fn = cache.get(encoding);
      if (!fn)
        cache.set(
          encoding,
          (fn = buildMsgSend(sig, toSuper === null ? objcMsgSendAddr : objcMsgSendSuperAddr)),
        );
      result = fn(receiver, selPtr, ...ffiArgs);
    }
    keepAlive([texts, toSuper]);
  } finally {
    // Whoever keeps a block copies it.
    for (const block of blocks) block.destroy();
  }

  if (sig.returnType === "block" && !sig.structReturn) {
    const { blockOfMethod } = require("./block") as typeof BlockTypes;
    const owner = (libobjc.symbols.class_getName(cls) as unknown as string | null) ?? "";
    return blockOfMethod(
      { owner, selector: selName, classMethod: isClassTarget, encoding },
      result as bigint,
      owned,
    );
  }

  // Wrap object returns in proxy
  if (sig.returnType === "object" || sig.returnType === "class") {
    const resultPtr = result as bigint;
    if (initialized?.state === "consumed") {
      // It took the reference, and gave it back or not.
      const same = resultPtr === target ? initialized.self?.() : undefined;
      if (same !== undefined) {
        initialized.state = "owned";
        return same;
      }
      initialized.lost?.();
    }
    if (resultPtr === 0n) return null;
    // Class-target +alloc / +allocWithZone: returns an uninitialized
    // instance. Track the pointer so the FR callback can skip release
    // if the caller never chained an init (releasing an uninitialized
    // object can crash inside dealloc — see comment at the FR site).
    const allocated = isClassTarget && (selName === "alloc" || selName === "allocWithZone:");
    return wrapInstance(resultPtr, owned, allocated);
  }

  return result;
}

// ─── Module-level Proxy ─────────────────────────────────────────

const loadedFrameworks = new Set<string>();

// Pseudo-frameworks generated by the codegen that don't live under
// /System/Library/Frameworks/. Mirrors NON_FRAMEWORK_IMAGES in
// src/objc/fw-discovery.ts. The mapped libraries are loaded
// implicitly by every Bun process (via libSystem dependencies), so
// importing them is a no-op — we just skip the dlopen.
const PSEUDO_FRAMEWORKS = new Set(["ObjCRuntime"]);

function importFramework(name: string): void {
  if (loadedFrameworks.has(name)) return;
  if (PSEUDO_FRAMEWORKS.has(name)) {
    // libobjc.A.dylib (ObjCRuntime) is always present; no dlopen needed.
    loadedFrameworks.add(name);
    return;
  }

  // Use the C dlopen directly to load the framework into the process
  const libdl = dlopen("libdl.dylib", {
    dlopen: { args: [FFIType.cstring, FFIType.i32], returns: FFIType.u64 },
  });
  const path = `/System/Library/Frameworks/${name}.framework/${name}`;
  const handle = libdl.symbols.dlopen(cstr(path), 0x2) as bigint; // RTLD_NOW
  if (handle === 0n) {
    throw new Error(`Failed to load framework: ${name}`);
  }
  loadedFrameworks.add(name);
}

// Load a framework by absolute path (used by per-class generated wrappers
// which embed the full framework bundle path). No-op if already loaded.
const _loadedPaths = new Set<string>();
export function importFrameworkPath(absolutePath: string): void {
  if (!absolutePath) return;
  if (_loadedPaths.has(absolutePath)) return;
  const libdl = dlopen("libdl.dylib", {
    dlopen: { args: [FFIType.cstring, FFIType.i32], returns: FFIType.u64 },
  });
  const handle = libdl.symbols.dlopen(cstr(absolutePath), 0x2) as bigint;
  if (handle === 0n) throw new Error(`Failed to load framework at: ${absolutePath}`);
  _loadedPaths.add(absolutePath);
}

/**
 * Typed factory for per-class generated ObjC wrappers.
 *
 * The generated file declares the static + instance interfaces and calls
 * `wrapObjCClass<TStatic>("ClassName", "/path/to/Framework.framework/Framework")`.
 * The runtime returns a Proxy that dispatches every property access through
 * `class_getInstanceMethod` / `class_getClassMethod` + `method_getTypeEncoding`,
 * so all the per-method bodies the old emitter wrote are no longer generated.
 *
 * Inheritance is handled by the ObjC runtime itself — `class_getInstanceMethod`
 * walks the superclass chain — so child generated files only need to declare
 * own-class method signatures and `extends` the parent interface.
 */
export function wrapObjCClass<TStatic>(className: string, frameworkPath: string): TStatic {
  if (frameworkPath) {
    try {
      importFrameworkPath(frameworkPath);
    } catch {
      /* pseudo-frameworks (ObjCRuntime) have no dylib path; rely on getClass */
    }
  }
  let cls = getClass(className);
  if (cls === 0n) {
    _ensureBaselineFrameworks();
    cls = getClass(className);
  }
  if (cls === 0n) {
    throw new Error(
      `ObjC class not found after loading framework: ${className} (path: ${frameworkPath})`,
    );
  }
  // wrapClass() returns the generic ObjCClass DynamicMethod Proxy; the
  // typed static interface (TStatic) is structurally satisfied by the Proxy
  // — canonical Proxy return cast.
  return wrapClass(cls, className) as unknown as TStatic;
}

// Lazy-load the common system frameworks on first class miss so callers
// don't have to remember `objc.import("Foundation")` before touching
// NSURL / NSDate / etc. dlopens of system frameworks already in the
// dyld shared cache are essentially free.
const _LAZY_LOAD_FRAMEWORKS = [
  "Foundation",
  "CoreFoundation",
  "AppKit",
  "CoreLocation",
  "MapKit",
  "AVFoundation",
  "WebKit",
];
let _lazyLoadAttempted = false;
function _ensureBaselineFrameworks(): void {
  if (_lazyLoadAttempted) return;
  _lazyLoadAttempted = true;
  for (const fw of _LAZY_LOAD_FRAMEWORKS) {
    try {
      importFramework(fw);
    } catch {
      /* not present on this OS */
    }
  }
}

/** The top-level objc runtime Proxy */
export const runtime: ObjCRuntime = new Proxy({} as Record<string, unknown>, {
  get(target, prop: string) {
    // Check own properties first (low-level API methods added via Object.assign)
    if (prop in target) return (target as Record<string, unknown>)[prop];
    if (prop === "import") return importFramework;
    if (typeof prop === "symbol") return undefined;
    // Ignore common JS/Node properties
    if (prop === "then" || prop === "toJSON" || prop === "constructor") return undefined;

    // Treat as class name lookup; lazy-load common frameworks on first miss.
    let cls = getClass(prop);
    if (cls === 0n) {
      _ensureBaselineFrameworks();
      cls = getClass(prop);
    }
    if (cls === 0n) throw new Error(`ObjC class not found: ${prop}`);
    return wrapClass(cls, prop);
  },
  set(target, prop: string, value) {
    (target as Record<string, unknown>)[prop] = value;
    return true;
  },
  // Proxy synthesizes ObjCRuntime's index signature at access time —
  // canonical Proxy return cast.
}) as unknown as ObjCRuntime;

// ─── Varargs escape hatch ────────────────────────────────────────
//
// ObjC `method_getTypeEncoding()` does NOT encode variadic parameters
// (per Apple's ObjC runtime ABI). The
// codegen therefore cannot auto-emit a wrapper method for selectors
// that take `...`. Users call this helper directly, supplying the
// FFIType + value of every variadic argument at the call site.
//
// Example — `+[NSString stringWithFormat:]`:
//
//   import { objcVarArgs } from "src/objc/runtime";
//   import { FFIType } from "bun:ffi";
//   const cls = objc.cls("NSString");
//   const fmt = objc.nsString("Hello %@ - %d items");
//   const result = objcVarArgs(
//     cls,
//     "stringWithFormat:",
//     [{ type: FFIType.u64, value: fmt }],
//     [
//       { type: FFIType.u64, value: someNSString },
//       { type: FFIType.i32, value: 42 },
//     ],
//   );
export interface VarArgValue {
  type: FFIType;
  value: number | bigint | string | boolean;
}

/**
 * A struct passed by value as a variadic argument.
 *
 * AAPCS64 places every variadic argument on the stack, and a composite type
 * occupies `ceil(size / 8) * 8` bytes there — so passing one is a matter of
 * emitting its bytes padded to a whole number of slots, which is what
 * `_objc_msg_varargs_n` already copies into the callee's frame.
 *
 * Kept distinct from `VarArgValue` because a struct has no `FFIType`: only the
 * caller knows the layout, so only the caller can supply the bytes.
 */
export interface VarArgStruct {
  readonly bytes: Uint8Array;
}

export type VarArg = VarArgValue | VarArgStruct;

function _isStructArg(a: VarArg): a is VarArgStruct {
  return (a as VarArgStruct).bytes instanceof Uint8Array;
}

function _toBigint(v: VarArgValue["value"]): bigint {
  return typeof v === "bigint" ? v : BigInt(typeof v === "boolean" ? (v ? 1 : 0) : (v as number));
}

export function objcVarArgs(
  target: bigint,
  selectorName: string,
  fixedArgs: VarArgValue[],
  varArgs: VarArg[],
): bigint {
  // arm64 supports 0..6 fixed args; x86_64 currently only loads 0..4
  // (the 5th and 6th would need a stack-spill layout that's unimplemented;
  // see objc_call_x86_64.s _objc_msg_varargs_n). Throw on x86_64 if
  // 5+ would silently truncate; >6 throws on both.
  const isX64 = process.arch === "x64";
  const maxFixed = isX64 ? 4 : 6;
  if (fixedArgs.length > maxFixed) {
    throw new Error(
      `objcVarArgs: at most ${maxFixed} fixed args supported on ${process.arch}; ` +
        `got ${fixedArgs.length}. (Real ObjC variadic APIs use ≤ 2 fixed args; the cap is set ` +
        `at integer-bank capacity past self+sel. arm64 caps at 6, x86_64 caps at 4 — see ` +
        `_objc_msg_varargs_n in objc_call_x86_64.s.)`,
    );
  }
  // A FIXED argument keeps the normal method ABI: a floating-point one
  // travels in d0-d7, not in the integer bank. `_objc_msg_varargs_n` loads
  // the fixed buffer with `ldr x2..x7` and never touches a d register, so a
  // float here would arrive as its bit pattern in an integer register and the
  // callee would read whatever was in d0. Refuse rather than mis-pass — the
  // variadic slots below are a different case, where promotion to 8 bytes IS
  // the convention.
  const badFixed = fixedArgs.findIndex((a) => a.type === FFIType.f32 || a.type === FFIType.f64);
  if (badFixed >= 0) {
    throw new Error(
      `objcVarArgs: fixed argument ${badFixed} is floating-point, which the ` +
        "normal method ABI passes in d0-d7. `_objc_msg_varargs_n` forwards fixed " +
        "arguments in the integer bank only, so this would reach the callee in the " +
        "wrong register.",
    );
  }

  // Pack each variadic into 8 bytes — AAPCS64 variadic slots are
  // always 8 bytes wide (smaller ints sign/zero-extend, floats promote
  // to double, objects are pointers). Same packing for fixed args
  // since the thunk loads them from a buffer into x2..x7.
  function packBuffer(values: readonly VarArg[]): { ptr: bigint; len: number } {
    // A scalar takes one 8-byte slot; a struct takes as many whole slots as it
    // needs, which is how AAPCS64 lays a composite variadic out on the stack.
    const width = (a: VarArg): number => (_isStructArg(a) ? Math.ceil(a.bytes.length / 8) * 8 : 8);
    const len = values.reduce((n, a) => n + width(a), 0);
    if (len === 0) return { ptr: 0n, len: 0 };
    // Whole slots, so the thunk's 16-byte-rounded copy never reads past the
    // buffer — an over-read here would depend on whatever followed it.
    const b = new Uint8Array(Math.ceil(len / 16) * 16);
    const dv = new DataView(b.buffer);
    let off = 0;
    for (const a of values) {
      if (_isStructArg(a)) {
        // Padding in the final slot stays zero rather than undefined.
        b.set(a.bytes, off);
      } else if (a.type === FFIType.f64 || a.type === FFIType.f32) {
        dv.setFloat64(off, typeof a.value === "number" ? a.value : Number(a.value), true);
      } else {
        dv.setBigUint64(off, _toBigint(a.value) & 0xffffffffffffffffn, true);
      }
      off += width(a);
    }
    return { ptr: BigInt(ptr(b) as number), len };
  }
  const fixedPacked = packBuffer(fixedArgs);
  const varPacked = packBuffer(varArgs);
  const selPtr = sel(selectorName);
  return _libtramp.symbols.objc_msg_varargs_n(
    BigInt(objcMsgSendAddr),
    target,
    selPtr,
    fixedPacked.ptr,
    BigInt(fixedArgs.length),
    varPacked.ptr,
    BigInt(varPacked.len),
  ) as bigint;
}

const _libtramp = (() => {
  const path = nativeLibrary("libtrampoline.dylib");
  return dlopen(path, {
    // Generic variadic msgSend dispatcher. Replaces the older _1 / _2
    // per-arg-count thunks. Args:
    //   (msgSendPtr, self, sel, fixedArgsBuf, fixedArgsCount,
    //    varArgsBuf, varArgsByteLen)
    objc_msg_varargs_n: {
      args: [
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
      ],
      returns: FFIType.u64,
    },
    // Catches NSException across the FFI boundary via @try/@catch in
    // objc_safe.m. Args:
    //   (resultBuf*, msgSendPtr, target, sel, argsBuf, argCount)
    // Where argsBuf is an array of uint64 args (0..6) and the result
    // struct (32 bytes) is:
    //   [0..7]   uint64_t result
    //   [8..11]  int      caught (0 or 1)
    //   [12..15] padding
    //   [16..23] char*    name   (malloc'd, caller frees)
    //   [24..31] char*    reason (malloc'd, caller frees)
    objc_msg_safe_n: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.void,
    },
    // Fully-general safe-dispatch via NSInvocation. Handles ANY arg
    // shape (int, float, double, struct, object) by reflecting on
    // the method signature at runtime. ~10x slower than objc_msg_safe_n
    // but works for everything. Args: (resultBuf, target, sel, argsBuf, argCount).
    // argsBuf format: 16 bytes per arg (8 bytes value + 1 byte ObjC
    // type tag + 7 bytes padding).
    objc_msg_safe_invocation: {
      args: [FFIType.ptr, FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64],
      returns: FFIType.void,
    },
    // As above, but writes the WHOLE declared return value into a
    // caller-supplied buffer. Args: (outStruct, target, sel, argsBuf,
    // argCount, resultBuf, resultCap).
    objc_msg_safe_invocation_full: {
      args: [
        FFIType.ptr,
        FFIType.u64,
        FFIType.u64,
        FFIType.ptr,
        FFIType.u64,
        FFIType.ptr,
        FFIType.u64,
      ],
      returns: FFIType.void,
    },
    objc_safe_release_exception: { args: [FFIType.u64], returns: FFIType.void },
  });
})();

// Catches NSException raised by an ObjC method call (e.g. abstract-
// class init that calls `[NSException raise:...]`, or unrecognized
// selector). Returns either the message result OR a thrown JS Error
// carrying the NSException name + reason. Without this shim, the C++
// exception unwinds through Bun's runtime and panics the process.
//
// Supports 0..6 integer / pointer args. For float / struct args or
// HFA returns, route through the unsafe trampoline directly — this
// path is for the alloc / init / introspection surface where exception
// risk is highest, not for high-throughput numeric calls.
export function objcMsgSafe(target: bigint, selectorName: string, args: bigint[] = []): bigint {
  if (args.length > 6) {
    throw new Error(
      `objcMsgSafe: at most 6 args supported (target+sel+6 = 8 integer-bank slots, ` +
        `the AAPCS64 / SysV cap). Got ${args.length}. >6 would need a stack-spill ` +
        `layout — same constraint as _objc_msg_varargs_n.`,
    );
  }
  const resultBuf = new Uint8Array(32);
  const dv = new DataView(resultBuf.buffer);
  const argsBuf = new Uint8Array(args.length * 8);
  if (args.length > 0) {
    const av = new DataView(argsBuf.buffer);
    for (let i = 0; i < args.length; i++) {
      av.setBigUint64(i * 8, args[i]! & 0xffffffffffffffffn, true);
    }
  }
  const selPtr = sel(selectorName);
  _libtramp.symbols.objc_msg_safe_n(
    ptr(resultBuf) as Pointer,
    Number(objcMsgSendAddr) as Pointer,
    target,
    selPtr,
    // bun:ffi's Pointer is a branded number — zero pointer needs the brand
    // cast to satisfy the FFI signature.
    args.length > 0 ? (ptr(argsBuf) as Pointer) : (0 as unknown as Pointer),
    BigInt(args.length),
  );
  const caught = dv.getInt32(8, true);
  if (caught === 0) {
    return dv.getBigUint64(0, true);
  }
  // Read the malloc'd C strings from the result struct, then free them.
  const namePtr = dv.getBigUint64(16, true);
  const reasonPtr = dv.getBigUint64(24, true);
  const name = namePtr === 0n ? "<unknown>" : readCString(namePtr);
  const reason = reasonPtr === 0n ? "<unknown>" : readCString(reasonPtr);
  if (namePtr !== 0n) _libcFree(namePtr);
  if (reasonPtr !== 0n) _libcFree(reasonPtr);
  throw new Error(`ObjC NSException ${name}: ${reason}`);
}

// Fully-general safe-dispatch via NSInvocation reflection. Handles
// arbitrary arg shapes (int, double, float, object, class) — the
// objc_safe_n path covers only 0..6 integer/pointer args. Use this
// when you need to safely call a method with double/float args (e.g.
// initializers that take CGFloat / NSTimeInterval) and want to catch
// NSException across the FFI boundary.
//
// argShape is a parallel array describing each arg's ObjC type code:
//   "q"/"Q" = int64/uint64    "i"/"I" = int32/uint32
//   "d" = double                "f" = float
//   "@" = object                "#" = class
//   ":" = SEL                   "*" = char*
//   "B" = bool                  "^" = pointer
//
// args[i] is the value: bigint for int/object/ptr/SEL, number for
// float/double/bool. The TS-side packs each into 16 bytes (value + tag).
//
// Cost: ~10x slower than objcMsgSafe due to NSInvocation reflection;
// only use when you need ABI flexibility, not throughput.
export type ObjCArgValue = { type: string; value: bigint | number | boolean };
/**
 * A safe invocation's outcome, with the declared result preserved whole.
 *
 * `objcMsgSafeInvocation` returns the first eight bytes of the return value,
 * which cannot express an NSRect, an HFA, or any struct the method declares —
 * and truncating one yields a plausible partial value rather than an error.
 * This has all of it, its declared size and alignment, and whether it threw.
 */
export interface ObjCSafeResult {
  readonly ok: boolean;
  /** Declared return length in bytes; 0 for a void return. */
  readonly size: number;
  /** Declared return alignment. */
  readonly alignment: number;
  /** The return value's bytes, exactly `size` long. Empty for void. */
  readonly bytes: Uint8Array;
  readonly exceptionName?: string;
  readonly exceptionReason?: string;
}

/**
 * Safe invocation preserving the whole declared return value.
 *
 * `capacity` sizes the result buffer. A return larger than it is reported as a
 * failure rather than written partially — a short write here would be exactly
 * the silent truncation this exists to remove.
 *
 * The caught NSException is retained natively for the duration of the call and
 * released before returning; its name and reason are copied out. Holding the
 * object itself across the boundary would put its lifetime in the caller's
 * hands with no way to express that in the type.
 */
export function objcMsgSafeInvocationFull(
  target: bigint,
  selectorName: string,
  args: ObjCArgValue[] = [],
  capacity = 256,
): ObjCSafeResult {
  const out = new Uint8Array(48);
  const dv = new DataView(out.buffer);
  const resultBuf = new Uint8Array(capacity);
  const argsBuf = _packInvocationArgs(args);

  _libtramp.symbols.objc_msg_safe_invocation_full(
    ptr(out) as Pointer,
    target,
    sel(selectorName),
    args.length > 0 ? (ptr(argsBuf) as Pointer) : (0 as unknown as Pointer),
    BigInt(args.length),
    ptr(resultBuf) as Pointer,
    BigInt(capacity),
  );

  const size = Number(dv.getBigUint64(0, true));
  const caught = dv.getInt32(8, true);
  const namePtr = dv.getBigUint64(16, true);
  const reasonPtr = dv.getBigUint64(24, true);
  const alignment = Number(dv.getBigUint64(32, true));
  const exception = dv.getBigUint64(40, true);

  const name = namePtr === 0n ? undefined : readCString(namePtr);
  const reason = reasonPtr === 0n ? undefined : readCString(reasonPtr);
  if (namePtr !== 0n) _libcFree(namePtr);
  if (reasonPtr !== 0n) _libcFree(reasonPtr);
  if (exception !== 0n) _libtramp.symbols.objc_safe_release_exception(exception);

  if (caught !== 0) {
    return {
      ok: false,
      size: 0,
      alignment: 0,
      bytes: new Uint8Array(0),
      exceptionName: name,
      exceptionReason: reason,
    };
  }
  return {
    ok: true,
    size,
    alignment,
    // Copied, not a view: `resultBuf` is reused by nothing but is also not
    // pinned, and handing back a subarray ties the caller to its lifetime.
    bytes: resultBuf.slice(0, size),
  };
}

/** Pack `args` into the 16-bytes-per-argument buffer both invocation entry
 *  points read: value in bytes 0-7, ObjC type tag at byte 8. */
function _packInvocationArgs(args: ObjCArgValue[]): Uint8Array {
  const argsBuf = new Uint8Array(args.length * 16);
  if (args.length === 0) return argsBuf;
  const av = new DataView(argsBuf.buffer);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const off = i * 16;
    const tag = a.type;
    if (tag === "d" || tag === "f") {
      const num = typeof a.value === "number" ? a.value : Number(a.value);
      if (tag === "f") av.setFloat32(off, num, true);
      else av.setFloat64(off, num, true);
    } else {
      const v =
        typeof a.value === "bigint"
          ? a.value
          : BigInt(typeof a.value === "boolean" ? (a.value ? 1 : 0) : (a.value as number));
      av.setBigUint64(off, v & 0xffffffffffffffffn, true);
    }
    av.setUint8(off + 8, tag.charCodeAt(0));
  }
  return argsBuf;
}

/**
 * Safe invocation for a method whose return fits in a register.
 *
 * Built on `objcMsgSafeInvocationFull`, so it cannot truncate: a return larger
 * than eight bytes THROWS naming the full-result API rather than handing back
 * a prefix. `NSSize` and `NSRect` returns land here, and silently reporting
 * only their first field is the bug this avoids.
 *
 * The result is the value's bits, zero-extended: a negative `int` comes back as
 * its unsigned 32-bit pattern, for the caller to narrow by its declared type.
 *
 * An NSException becomes a JS Error, as before.
 */
export function objcMsgSafeInvocation(
  target: bigint,
  selectorName: string,
  args: ObjCArgValue[] = [],
): bigint {
  const r = objcMsgSafeInvocationFull(target, selectorName, args, 8);
  if (!r.ok) {
    const reason = r.exceptionReason ?? "<unknown>";
    if (reason.includes("refusing to truncate")) {
      throw new Error(
        `objcMsgSafeInvocation(${selectorName}): the return value does not fit in ` +
          "eight bytes. Use objcMsgSafeInvocationFull, which reports the declared " +
          "size and alignment, rather than reading a prefix of the value.",
      );
    }
    throw new Error(
      `NSException ${r.exceptionName ?? "<unknown>"}: ${reason} ` +
        `(while sending ${selectorName})`,
    );
  }
  // `bytes` is exactly as long as the declared result — four for an `int`, one
  // for a `BOOL`, none for `void` — so it is widened through a zeroed register.
  const register = new Uint8Array(8);
  register.set(r.bytes);
  return new DataView(register.buffer).getBigUint64(0, true);
}

const _libc = dlopen("libc.dylib", {
  free: { args: [FFIType.u64], returns: FFIType.void },
});
function _libcFree(p: bigint): void {
  _libc.symbols.free(p);
}
