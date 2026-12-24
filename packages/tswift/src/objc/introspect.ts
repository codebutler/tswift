/**
 * What the Objective-C runtime has of one framework: classes, their methods
 * and protocols. Runs in a process of its own (`fw-codegen-cli.ts`), because
 * what the runtime lists depends on what is loaded.
 */
import { dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import type { LoadedClass } from "./api";
import { discoverFrameworkClasses, resolveFrameworkBinaryPath } from "./fw-discovery";
import { protocolsOf } from "./members";
import { discoverProtocols, type ProtocolSpec } from "./protocol-discovery";

/** What the headers declare, as far as every framework's process has to know. */
export interface Wanted {
  /** Every selector that a header declares, after `+` or `-`. Of a class that
   *  no header declares, the runtime's own methods with one of these are
   *  listed; there is no saying more of it. */
  readonly selectors: readonly string[];
  /** Every class and every protocol that a header declares. */
  readonly classes: readonly string[];
  readonly protocols: readonly string[];
}

/** What the framework's own headers declare. It can be in the library of
 *  another framework, or in one that is not public. */
export interface Own {
  /** By class, what it and its protocols declare. The runtime would list what
   *  every loaded category adds, and 63% of that is in no header. */
  readonly classes: Readonly<Record<string, readonly string[]>>;
  /** What its categories declare of the classes of other frameworks. */
  readonly categories: Readonly<Record<string, readonly string[]>>;
  /** What the classes that its own inherit from declare, elsewhere. */
  readonly inherited: Readonly<Record<string, readonly string[]>>;
  readonly protocols: readonly string[];
}

export interface FrameworkDescription {
  /** With what its classes inherit from, which gets no wrapper here. */
  readonly classes: readonly LoadedClass[];
  readonly protocols: readonly ProtocolSpec[];
  /** By class, the methods of `Own.categories`, as in `LoadedClass`. */
  readonly categories: Readonly<Record<string, LoadedClass["methods"]>>;
  /** Classes that a header declares and the runtime does not have. */
  readonly missing: readonly string[];
}

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  object_getClass: { args: [FFIType.u64], returns: FFIType.u64 },
  class_getSuperclass: { args: [FFIType.u64], returns: FFIType.u64 },
  class_getName: { args: [FFIType.u64], returns: FFIType.cstring },
  class_copyMethodList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
  class_getInstanceMethod: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  sel_registerName: { args: [FFIType.cstring], returns: FFIType.u64 },
  method_getName: { args: [FFIType.u64], returns: FFIType.u64 },
  method_getTypeEncoding: { args: [FFIType.u64], returns: FFIType.cstring },
  sel_getName: { args: [FFIType.u64], returns: FFIType.cstring },
});
const { symbols: libc } = dlopen("/usr/lib/libSystem.B.dylib", {
  free: { args: [FFIType.u64], returns: FFIType.void },
});

const classNamed = (name: string): bigint =>
  libobjc.symbols.objc_getClass(Buffer.from(`${name}\0`)) as bigint;

/** Those of `declared` that a class has. It can inherit one that only its own
 *  header declares. */
function declaredMethods(cls: bigint, declared: readonly string[]): [string, string][] {
  const meta = libobjc.symbols.object_getClass(cls) as bigint;
  return declared.flatMap((selector): [string, string][] => {
    const method = libobjc.symbols.class_getInstanceMethod(
      selector.startsWith("+") ? meta : cls,
      libobjc.symbols.sel_registerName(Buffer.from(`${selector.slice(1)}\0`)) as bigint,
    ) as bigint;
    const encoding = method === 0n ? null : libobjc.symbols.method_getTypeEncoding(method);
    return encoding === null ? [] : [[selector, String(encoding)]];
  });
}

/** The methods that a class has itself, of those with one of `selectors`. */
function ownMethods(cls: bigint, selectors: ReadonlySet<string>): [string, string][] {
  const out = new Map<string, string>();
  for (const [sign, target] of [
    ["-", cls],
    ["+", libobjc.symbols.object_getClass(cls) as bigint],
  ] as const) {
    const count = new Uint32Array(1);
    const list = libobjc.symbols.class_copyMethodList(target, ptr(count)) as bigint;
    if (list === 0n) continue;
    for (const method of new BigUint64Array(
      toArrayBuffer(Number(list) as Pointer, 0, count[0]! * 8),
    )) {
      const selector = `${sign}${String(libobjc.symbols.sel_getName(libobjc.symbols.method_getName(method) as bigint))}`;
      const encoding = libobjc.symbols.method_getTypeEncoding(method);
      if (encoding !== null && selectors.has(selector) && !out.has(selector))
        out.set(selector, String(encoding));
    }
    libc.free(list);
  }
  return [...out];
}

export function describeFramework(
  framework: string,
  wanted: Wanted,
  own: Own,
): FrameworkDescription {
  if (resolveFrameworkBinaryPath(framework) === null)
    throw new Error(`Framework not found: ${framework}`);
  const declared = new Set(wanted.classes);
  const selectors = new Set(wanted.selectors);
  const protocols = new Set(wanted.protocols);
  // Loads the framework.
  const inImage = discoverFrameworkClasses(framework).filter((name) => !declared.has(name));
  const missing = Object.keys(own.classes)
    .filter((name) => classNamed(name) === 0n);
  const wrapped = new Set(
    [...Object.keys(own.classes), ...inImage].filter((name) => classNamed(name) !== 0n),
  );
  const classes = new Map<string, LoadedClass>();
  for (const name of [...wrapped].sort()) {
    for (let cls = classNamed(name); cls !== 0n;) {
      const above = libobjc.symbols.class_getSuperclass(cls) as bigint;
      const is = String(libobjc.symbols.class_getName(cls));
      if (classes.has(is)) break;
      classes.set(is, {
        name: is,
        superclass: above === 0n ? null : String(libobjc.symbols.class_getName(above)),
        framework: wrapped.has(is) ? framework : null,
        ...(declared.has(is)
          ? {
              methods: declaredMethods(cls, own.classes[is] ?? own.inherited[is] ?? []),
              protocols: [],
            }
          : {
              methods: ownMethods(cls, selectors),
              protocols: protocolsOf(cls, (protocol) => protocols.has(protocol)),
            }),
      });
      cls = above;
    }
  }
  const categories = Object.fromEntries(
    Object.entries(own.categories)
      .map(
        ([name, declares]) =>
          [
            name,
            classNamed(name) === 0n ? [] : declaredMethods(classNamed(name), declares),
          ] as const,
      ),
  );
  return {
    classes: [...classes.values()],
    categories,
    protocols: discoverProtocols([...wrapped], own.protocols, protocols),
    missing,
  };
}
