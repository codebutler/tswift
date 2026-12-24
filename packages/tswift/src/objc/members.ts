/**
 * What a name is on an Objective-C object: a property, a method, or a method
 * that a protocol lets a class leave out. The headers say it, through
 * `generated/objc/_members.ts`; the types of the generated files come from the
 * same (`api.ts`), so what is a property there is one here.
 */
import { dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import type * as Generated from "../../generated/objc/_members";
import type { MemberTable, TableEntry } from "./api";

const { symbols: objc } = dlopen("/usr/lib/libobjc.A.dylib", {
  class_getName: { args: [FFIType.u64], returns: FFIType.cstring },
  class_getSuperclass: { args: [FFIType.u64], returns: FFIType.u64 },
  class_getInstanceMethod: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  class_getClassMethod: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  class_copyProtocolList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
  protocol_copyProtocolList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
  protocol_getName: { args: [FFIType.u64], returns: FFIType.cstring },
  sel_registerName: { args: [FFIType.cstring], returns: FFIType.u64 },
});
const { symbols: libc } = dlopen("/usr/lib/libSystem.B.dylib", {
  free: { args: [FFIType.u64], returns: FFIType.void },
});

/** The protocols that a class conforms to by itself, of those that `known` has,
 *  looking through the others for what they refine. */
export function protocolsOf(cls: bigint, known: (protocol: string) => boolean): string[] {
  const out = new Set<string>();
  const see = (copy: (count: Pointer) => bigint): void => {
    const count = new Uint32Array(1);
    const list = copy(ptr(count));
    if (list === 0n) return;
    for (const protocol of new BigUint64Array(
      toArrayBuffer(Number(list) as Pointer, 0, count[0]! * 8),
    )) {
      const name = String(objc.protocol_getName(protocol));
      if (known(name)) out.add(name);
      else see((n) => objc.protocol_copyProtocolList(protocol, n) as bigint);
    }
    libc.free(list);
  };
  see((n) => objc.class_copyProtocolList(cls, n) as bigint);
  return [...out];
}

/** Whether the caller of a method owns what it gives: Clang goes by the first
 *  word of the selector (`ObjCMethodDecl::getMethodFamily`), which ends where
 *  no small letter follows. `initialFirstResponder` is not an `init`. */
export function givesAway(selector: string, classMethod: boolean): boolean {
  const name = selector.slice(
    Array.from(selector)
      .findIndex((c) => c !== "_"),
  );
  const family = ["alloc", "copy", "init", "mutableCopy", "new"].find((word) => {
    const next = name.charAt(word.length);
    return name.startsWith(word) && !(next >= "a" && next <= "z");
  });
  return family !== undefined && !(family === "init" && classMethod);
}

export type Member =
  /** Selectors, the second null where it cannot be set. */
  | { readonly kind: "property"; readonly getter: string; readonly setter: string | null }
  | { readonly kind: "method" }
  /** The object does not have it, as its protocol allows. */
  | { readonly kind: "absent" }
  /** What sets a property, which is assigned instead. */
  | { readonly kind: "setter"; readonly property: string };

let read: MemberTable | null = null;

function table(): MemberTable {
  // A megabyte that a program without Objective-C never needs.
  return (read ??= JSON.parse(
    (require("../../generated/objc/_members") as typeof Generated).members,
  ) as MemberTable);
}

/** The classes and protocols that say what an object of a class has. */
export function levelNames(
  cls: bigint,
): readonly { readonly kind: "class" | "protocol"; readonly name: string }[] {
  const known = namesOf.get(cls);
  if (known) return known;
  const { classes, protocols } = table();
  const name = String(objc.class_getName(cls));
  const conforms = new Set(
    name in classes ? classes[name]!.conforms : protocolsOf(cls, (p) => p in protocols),
  );
  for (const p of conforms)
    for (const refined of protocols[p]?.conforms ?? []) conforms.add(refined);
  const above = objc.class_getSuperclass(cls) as bigint;
  const out = [
    { kind: "class" as const, name },
    ...[...conforms].map((p) => ({ kind: "protocol" as const, name: p })),
    ...(above === 0n ? [] : levelNames(above)),
  ];
  namesOf.set(cls, out);
  return out;
}
const namesOf = new Map<
  bigint,
  readonly { readonly kind: "class" | "protocol"; readonly name: string }[]
>();

const levelsOf = new Map<bigint, readonly (readonly TableEntry[])[]>();

/** What the headers say of a class and of all it inherits from, that first:
 *  for each, of the class and then of its protocols. */
function levels(cls: bigint): readonly (readonly TableEntry[])[] {
  const known = levelsOf.get(cls);
  if (known) return known;
  const { classes, protocols } = table();
  const own = classes[String(objc.class_getName(cls))];
  const conforms = new Set(own ? own.conforms : protocolsOf(cls, (name) => name in protocols));
  for (const name of conforms)
    for (const refined of protocols[name]?.conforms ?? []) conforms.add(refined);
  const above = objc.class_getSuperclass(cls) as bigint;
  const out = [
    ...(above === 0n ? [] : levels(above)),
    [...(own ? [own] : []), ...[...conforms].flatMap((name) => protocols[name] ?? [])],
  ];
  levelsOf.set(cls, out);
  return out;
}

const METHOD: Member = { kind: "method" };
const found = new Map<bigint, Map<string, Member>>();

function find(
  cls: bigint,
  name: string,
  classMember: boolean,
  selectors: readonly string[],
): Member {
  const sign = classMember ? "+" : "-";
  const defaultSetter = `set${name.charAt(0).toUpperCase()}${name.slice(1)}:`;
  const all = levels(cls);
  const has = (selector: string): boolean => {
    const address = objc.sel_registerName(Buffer.from(`${selector}\0`)) as bigint;
    return (
      (classMember
        ? objc.class_getClassMethod(cls, address)
        : objc.class_getInstanceMethod(cls, address)) !== 0n
    );
  };
  const mayLack = (selector: string): boolean =>
    all.some((level) => level.some(({ optional }) => optional?.includes(`${sign}${selector}`)));
  const absent = selectors.some(mayLack) && !selectors.some(has);
  if (absent) return { kind: "absent" };

  // The class furthest up that has it decides, as an object is one of that too.
  const formOf = (getter: string): boolean | string | null | undefined => {
    for (const level of all)
      for (const { members } of level) if (members && getter in members) return members[getter];
    return undefined;
  };
  const form = formOf(`${sign}${name}`);
  if (form !== undefined && form !== false) {
    const setters = all
      .flatMap((level) => level.map(({ members }) => members?.[`${sign}${name}`]))
      .reverse();
    const setter = setters.find((s) => s === true || typeof s === "string");
    return {
      kind: "property",
      getter: name,
      setter: setter === true ? defaultSetter : setter || null,
    };
  }
  const setter = `${name}:`;
  for (const { members = {} } of all.flat()) {
    for (const [getter, sets] of Object.entries(members)) {
      const is = getter.slice(1);
      if (
        getter[0] !== sign ||
        (sets === true ? `set${is.charAt(0).toUpperCase()}${is.slice(1)}:` : sets) !== setter
      )
        continue;
      if (formOf(getter) !== false) return { kind: "setter", property: is };
    }
  }
  return METHOD;
}

/** What `name` is on objects of a class, or on the class. `selectors` are those
 *  that a method of the name can have. */
export function memberOf(
  cls: bigint,
  name: string,
  classMember: boolean,
  selectors: readonly string[],
): Member {
  const own = found.get(cls) ?? new Map<string, Member>();
  found.set(cls, own);
  const key = classMember ? `+${name}` : name;
  const known = own.get(key);
  if (known) return known;
  const member = find(cls, name, classMember, selectors);
  own.set(key, member);
  return member;
}
