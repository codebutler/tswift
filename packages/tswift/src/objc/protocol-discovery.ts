/**
 * The Objective-C protocols that the runtime has. It does not say whose they
 * are. One that a header declares belongs to the header's framework, and any
 * other to each framework with a class that conforms to it.
 */

import { CString, dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";

function cstr(s: string): Buffer {
  return Buffer.from(s + "\0");
}
const readCStr = (p: bigint): string =>
  p === 0n ? "" : new CString(Number(p) as Pointer).toString();

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_copyProtocolList: { args: [FFIType.ptr], returns: FFIType.u64 },
  protocol_getName: { args: [FFIType.u64], returns: FFIType.u64 },
  protocol_copyMethodDescriptionList: {
    args: [FFIType.u64, FFIType.bool, FFIType.bool, FFIType.ptr],
    returns: FFIType.u64,
  },
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  protocol_copyProtocolList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
  class_conformsToProtocol: { args: [FFIType.u64, FFIType.u64], returns: FFIType.bool },
  sel_getName: { args: [FFIType.u64], returns: FFIType.u64 },
  objc_getProtocol: { args: [FFIType.cstring], returns: FFIType.u64 },
});

const libdl = dlopen("libdl.dylib", {
  free: { args: [FFIType.u64], returns: FFIType.void },
});

// ─── Public types ──────────────────────────────────────────────────────────

export interface ProtocolMethodSpec {
  /** ObjC selector, e.g. "locationManager:didUpdateLocations:" */
  selector: string;
  /** Type encoding string from objc_method_description.types */
  encoding: string;
  /** Whether the method is required (vs @optional) */
  required: boolean;
  /** Instance method (true) or class method (false) */
  isInstance: boolean;
  /** The protocol that has it: this one, or one that it refines. */
  protocol: string;
}

export interface ProtocolSpec {
  /** Protocol name as it appears in the runtime, e.g. "CLLocationManagerDelegate" */
  name: string;
  /** Methods, both required + optional, with those of the protocols that it
   *  refines. An object is an `NSObject`, so what that conforms to is not here. */
  methods: ProtocolMethodSpec[];
}

// ─── Discovery internals ───────────────────────────────────────────────────

interface MethodDescription {
  sel: bigint;
  types: bigint;
}

function readMethodDescriptions(arrPtr: bigint, count: number): MethodDescription[] {
  // struct objc_method_description { SEL name; char *types; } — 16 bytes each
  if (arrPtr === 0n || count === 0) return [];
  const ab = toArrayBuffer(Number(arrPtr) as Pointer, 0, count * 16);
  const view = new BigUint64Array(ab);
  const out: MethodDescription[] = [];
  for (let i = 0; i < count; i++) {
    out.push({ sel: view[i * 2], types: view[i * 2 + 1] });
  }
  return out;
}

function listProtocolMethods(
  proto: bigint,
  protocol: string,
  required: boolean,
  isInstance: boolean,
): ProtocolMethodSpec[] {
  const countBuf = new Uint32Array(1);
  const arrPtr = libobjc.symbols.protocol_copyMethodDescriptionList(
    proto,
    required,
    isInstance,
    ptr(countBuf),
  ) as bigint;
  const count = countBuf[0];
  const descs = readMethodDescriptions(arrPtr, count);

  const out: ProtocolMethodSpec[] = [];
  for (const d of descs) {
    if (d.sel === 0n) continue;
    const selector = readCStr(libobjc.symbols.sel_getName(d.sel) as bigint);
    const encoding = readCStr(d.types);
    if (!selector || !encoding) continue;
    if (selector.startsWith("_") || selector.startsWith(".")) continue;
    out.push({ selector, encoding, required, isInstance, protocol });
  }

  if (arrPtr !== 0n) libdl.symbols.free(arrPtr);
  return out;
}

const nameOf = (proto: bigint): string =>
  readCStr(libobjc.symbols.protocol_getName(proto) as bigint);

/** A list that the runtime made for its caller. */
function protocolList(copy: (count: Pointer) => bigint): bigint[] {
  const count = new Uint32Array(1);
  const list = copy(ptr(count));
  if (list === 0n) return [];
  const out = [
    ...new BigUint64Array(toArrayBuffer(Number(list) as Pointer, 0, count[0]! * 8)),
  ].filter((proto) => proto !== 0n);
  libdl.symbols.free(list);
  return out;
}

/** A protocol and those that it refines, nearest first, but what an `NSObject`
 *  conforms to anyway. */
function withRefined(proto: bigint): bigint[] {
  const base = libobjc.symbols.objc_getClass(cstr("NSObject")) as bigint;
  const out = new Map([[nameOf(proto), proto]]);
  for (const from of out.values()) {
    for (const refined of protocolList(
      (count) => libobjc.symbols.protocol_copyProtocolList(from, count) as bigint,
    )) {
      if (
        !out.has(nameOf(refined)) &&
        !(libobjc.symbols.class_conformsToProtocol(base, refined) as boolean)
      )
        out.set(nameOf(refined), refined);
    }
  }
  return [...out.values()];
}

function describeProtocol(proto: bigint): ProtocolSpec {
  const name = nameOf(proto);
  const methods = withRefined(proto).flatMap((from) => [
    ...listProtocolMethods(from, nameOf(from), true, true),
    ...listProtocolMethods(from, nameOf(from), false, true),
    ...listProtocolMethods(from, nameOf(from), true, false),
    ...listProtocolMethods(from, nameOf(from), false, false),
  ]);
  // The nearest protocol's.
  const seen = new Set<string>();
  const dedup: ProtocolMethodSpec[] = [];
  for (const m of methods) {
    const key = `${m.isInstance ? "i" : "c"}:${m.selector}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(m);
  }
  return { name, methods: dedup };
}

function loadAllProtocols(): bigint[] {
  return protocolList((count) => libobjc.symbols.objc_copyProtocolList(count) as bigint);
}

const named = (name: string): bigint => libobjc.symbols.objc_getProtocol(cstr(name)) as bigint;

/** Those of `own`, which headers declare, that there are, and those that one of
 *  `classes` conforms to and no header (`declared`) has. */
export function discoverProtocols(
  classes: readonly string[],
  own: readonly string[],
  declared: ReadonlySet<string>,
): ProtocolSpec[] {
  const addresses = classes
    .map((name) => libobjc.symbols.objc_getClass(cstr(name)) as bigint)
    .filter((cls) => cls !== 0n);
  const others = loadAllProtocols().filter((protocol) => {
    const name = readCStr(libobjc.symbols.protocol_getName(protocol) as bigint);
    return (
      name !== "" &&
      !name.startsWith("_") &&
      !name.startsWith(".") &&
      !declared.has(name) &&
      addresses.some((cls) => libobjc.symbols.class_conformsToProtocol(cls, protocol) as boolean)
    );
  });
  const found = new Map(
    [
      ...own
        .map(named)
        .filter((protocol) => protocol !== 0n),
      ...others,
    ]
      .map(describeProtocol)
      .map((spec) => [spec.name, spec]),
  );
  return (
    [...found.values()]
      .filter((spec) => spec.methods.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name))
  );
}
