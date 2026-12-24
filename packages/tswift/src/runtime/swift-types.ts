/**
 * Metadata for the types a function catalog names, found through the
 * descriptors their libraries export. No type name is mangled here.
 */
import { CString, ptr, read, type Pointer } from "bun:ffi";
import { clientLibrary } from "../native-library";
import type { DescriptorEntry, EmittedType, FunctionCatalog } from "../codegen/function-catalog";
import type { ImportedKind, ImportedRaw } from "../codegen/imported-names";
import type { Requirement, SwiftType } from "../codegen/swift-type";
import { associatedType } from "./associated-type";
import {
  classWithDescriptor,
  inheritsFrom,
  isClass,
  isSubclassOf,
  objcClassMetadata,
} from "./class-metadata";
import { boundMetadata } from "./generic-metadata";
import type { SwiftCore, SwiftRuntime } from ".";
import { entry, MetadataMap } from "./metadata-map";
import { nativeBytes, nativeWord, nativeWords } from "./native-bytes";
import { compareVersions, macOSVersion } from "./os-version";
import { swiftTypeName } from "./type-name";

/** What a call's generic parameters stand for, by depth and index. */
export class Generics {
  readonly #levels: (bigint | undefined)[][];
  #open = 0;
  /** Results a closure gave that the function only passes on. Swift carries
   *  their place in this list. */
  carried?: { readonly key: string; readonly outcomes: (() => unknown)[] };

  constructor(counts: readonly number[]) {
    this.#levels = counts.map((n) => Array.from({ length: n }, () => undefined));
    for (const n of counts) this.#open += n;
  }

  copy(): Generics {
    const out = new Generics([]);
    for (const level of this.#levels) out.#levels.push(level.slice());
    out.#open = this.#open;
    return out;
  }

  /** Only `set` changes them, which counts. */
  get params(): readonly (readonly (bigint | undefined)[])[] {
    return this.#levels;
  }

  /** How many are not known yet. */
  get open(): number {
    return this.#open;
  }

  /** Every one in order, 0n where it is not known. */
  get all(): bigint[] {
    const out: bigint[] = [];
    for (const level of this.params) for (const m of level) out.push(m ?? 0n);
    return out;
  }

  get(depth: number, index: number): bigint | undefined {
    return this.params[depth]?.[index];
  }

  set(depth: number, index: number, metadata: bigint): void {
    const level = this.#levels[depth];
    if (!level || index >= level.length) throw new Error(`no generic parameter ${depth}.${index}`);
    if (level[index] !== undefined) return;
    level[index] = metadata;
    this.#open--;
  }
}

/** Swift's metadata kinds that matter here (include/swift/ABI/MetadataKind.def). */
const KIND = {
  struct: 0x200,
  enum: 0x201,
  optional: 0x202,
  tuple: 0x301,
  function: 0x302,
  existential: 0x303,
} as const;
/** `FunctionTypeFlags`: a thick Swift function, escaping (MetadataValues.h). */
const ESCAPING_FUNCTION = 1n << 26n;
/** `ProtocolClassConstraint`: 0 is class-bound, 1 is any (MetadataValues.h:518). */
const ANY_CLASS = 1n;
/** `DynamicCastFlags` (MetadataValues.h:315). */
const CAST = { unconditional: 1n, take: 2n, destroyOnFailure: 4n } as const;

function relativeOffset(at: bigint): bigint {
  const bytes = nativeBytes(at, 4);
  return BigInt(new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true));
}

/** The C string a relative pointer at `at` points to; "" for null. */
function relativeString(at: bigint): string {
  const offset = relativeOffset(at);
  return offset === 0n ? "" : new CString(Number(at + offset) as Pointer).toString();
}

/** A non-generic type's metadata: call its descriptor's access function, a
 *  rel32 at +12 of TargetTypeContextDescriptor (include/swift/ABI/Metadata.h). */
function metadataFromDescriptor(rt: SwiftRuntime, descriptor: bigint): bigint {
  const at = descriptor + 12n;
  return rt.callAccessor(at + relativeOffset(at));
}

/** How many generic parameters a struct or enum has, with those of the types
 *  it is in. A generic one's descriptor has seven words, then two of caching,
 *  then `NumParams` (ABI/GenericContext.h, ABI/MetadataValues.h `isGeneric`). */
function genericParamCount(descriptor: bigint): number {
  const bytes = nativeBytes(descriptor, 4);
  if ((bytes[0]! & 0x80) === 0) return 0;
  const header = nativeBytes(descriptor + 36n, 2);
  return header[0]! | (header[1]! << 8);
}

/** Where a class's own generic arguments are in its metadata, and how many:
 *  they are the first of its immediate members. The descriptor has seven words
 *  a value type's does not, among them the bounds, or for a superclass that may
 *  grow the address of a record of them (`TargetClassDescriptor`,
 *  ABI/Metadata.h; `getImmediateMembersOffset`). */
function classArguments(descriptor: bigint): { offset: bigint; count: number } {
  const head = nativeBytes(descriptor, 56);
  const view = new DataView(head.buffer, head.byteOffset, 56);
  const flags = view.getUint32(0, true);
  if ((flags & 0x80) === 0) return { offset: 0n, count: 0 };
  const kind = flags >>> 16;
  const HAS_RESILIENT_SUPERCLASS = 1 << 13,
    IMMEDIATE_MEMBERS_NEGATIVE = 1 << 12;
  const count = view.getUint16(52, true);
  if ((kind & HAS_RESILIENT_SUPERCLASS) !== 0) {
    const at = descriptor + 24n;
    return { offset: BigInt.asIntN(64, nativeWord(at + relativeOffset(at))), count };
  }
  const words =
    (kind & IMMEDIATE_MEMBERS_NEGATIVE) !== 0
      ? -view.getUint32(24, true)
      : view.getUint32(28, true) - view.getUint32(32, true);
  return { offset: BigInt(words * 8), count };
}

export class TypeResolver {
  readonly core: SwiftCore;
  private readonly descriptors = new Map<string, bigint>();
  private readonly nominals = new Map<string, MetadataMap<bigint>>();
  private readonly tuples = new MetadataMap<bigint>();
  private readonly conformances = new Map<string, Map<bigint, bigint>>();
  private readonly available = new Map<string, boolean>();

  constructor(
    readonly rt: SwiftRuntime,
    private entries: Readonly<Record<string, DescriptorEntry>>,
    private imports: Readonly<Record<string, ImportedKind>> = {},
    private raws: Readonly<Record<string, ImportedRaw>> = {},
    private emitted: Readonly<Record<string, EmittedType>> = {},
    private readonly openClient: (module: string) => bigint = (module) =>
      rt.dl.open(clientLibrary(module)),
  ) {
    this.core = rt.core;
  }

  /** Know of more. What was not there, or did not conform, now may. */
  extend(catalog: Pick<FunctionCatalog, "descriptors" | "imported" | "raws" | "emitted">): void {
    this.entries = catalog.descriptors;
    this.imports = catalog.imported;
    this.raws = catalog.raws;
    this.emitted = catalog.emitted;
    for (const known of [this.available, this.conformances, this.byAssociatedType]) known.clear();
  }

  /** A type's or protocol's descriptor, or null for one Swift has none for. */
  descriptor(name: string): bigint | null {
    const hit = this.descriptors.get(name);
    if (hit !== undefined) return hit;
    const entry = this.entries[name];
    if (!entry) return null;
    const handle = this.library(entry);
    if (handle === null)
      throw new Error(`${name}: library ${entry.library.slice(1)} is not on this system`);
    const address = this.rt.dl.resolve(handle, entry.symbol);
    // The SDK is newer than the system.
    if (address === 0n) throw new Error(`${name} is not on macOS ${macOSVersion()}`);
    this.descriptors.set(name, address);
    return address;
  }

  /** Whether this system has a type or protocol the SDK declares: it may be
   *  older than the SDK. */
  isAvailable(name: string): boolean {
    let known = this.available.get(name);
    if (known === undefined) {
      const entry = this.entries[name];
      const handle = entry && this.library(entry);
      this.available.set(
        name,
        (known = !entry || (handle !== null && this.rt.dl.resolve(handle!, entry.symbol) !== 0n)),
      );
    }
    return known;
  }

  private library(entry: DescriptorEntry): bigint | null {
    return entry.library === "+Core"
      ? this.rt.swiftCore
      : entry.library.startsWith("+")
        ? this.rt.dl.openSwiftOverlay(entry.library.slice(1))
        : this.rt.dl.openFramework(entry.library);
  }

  /** The witness table for `metadata: protocol`; 0n if it does not conform. */
  witness(metadata: bigint, protocol: string): bigint {
    return entry(
      entry(this.conformances, protocol, () => new Map<bigint, bigint>()),
      metadata,
      () => {
        const descriptor = this.descriptor(protocol);
        if (descriptor === null) throw new Error(`no descriptor for protocol ${protocol}`);
        return this.rt.conformance(metadata, descriptor);
      },
    );
  }

  /** A type's metadata, or null while it depends on an unknown parameter. */
  metadata(
    type: SwiftType,
    generics: Generics,
    requirements: readonly Requirement[] = [],
  ): bigint | null {
    const each = (types: readonly SwiftType[]): bigint[] | null => {
      const out: bigint[] = [];
      for (const t of types) {
        const m = this.metadata(t, generics, requirements);
        if (m === null) return null;
        out.push(m);
      }
      return out;
    };
    switch (type.k) {
      case "nominal": {
        // `Section` written inside `Section<…>`: its arguments are to be inferred.
        if (!type.args?.length && this.isGeneric(type.name)) return null;
        const args = each(type.args ?? []);
        return args && this.nominal(type.name, args);
      }
      case "param":
        return generics.get(type.depth, type.index) ?? null;
      case "self":
        return generics.get(0, 0) ?? null;
      case "member": {
        const base = this.metadata(type.base, generics, requirements);
        if (base === null) return null;
        const protocol = type.protocol ?? this.declaringProtocol(type, base, requirements);
        return associatedType(
          this.rt,
          base,
          this.requireWitness(base, protocol),
          this.descriptor(protocol)!,
          type.name,
        );
      }
      case "tuple": {
        const elements = each(type.elements);
        return elements && this.tuple(elements);
      }
      case "function":
        return this.functionMetadata();
      case "metatype": {
        const of = this.metadata(type.of, generics, requirements);
        return of && (this.core.swift_getMetatypeMetadata(of) as bigint);
      }
      case "existential": {
        if (!type.superclass) return this.existential(type.protocols);
        const superclass = this.metadata(type.superclass, generics, requirements);
        return superclass && this.existential(type.protocols, superclass);
      }
      case "inout":
        return this.metadata(type.of, generics, requirements);
      case "opaque":
        return null;
    }
  }

  isTuple(metadata: bigint): boolean {
    return Number(nativeWord(metadata)) === KIND.tuple;
  }

  private declaringProtocol(
    type: SwiftType & { k: "member" },
    base: bigint,
    requirements: readonly Requirement[],
  ): string {
    const names = requirements.flatMap((r) => (r.k === "conforms" ? [r.protocol] : []));
    // What `Rows == TableForEachContent<Data>` conforms to is not written out.
    for (const name of new Set([...names, ...this.declaring(type.name)])) {
      if (this.descriptor(name) === null || this.witness(base, name) === 0n) continue;
      if (this.hasAssociatedType(name, type.name)) return name;
    }
    throw new Error(`cannot tell which protocol declares ${type.name}`);
  }

  /** Every protocol with an associated type of this name. */
  private declaring(name: string): readonly string[] {
    let found = this.byAssociatedType.get(name);
    if (!found) {
      found = Object.entries(this.entries)
        .flatMap(([p, { kind }]) =>
          kind === "protocol" && this.isAvailable(p) && this.hasAssociatedType(p, name) ? [p] : [],
        );
      this.byAssociatedType.set(name, found);
    }
    return found;
  }

  private readonly byAssociatedType = new Map<string, readonly string[]>();

  private hasAssociatedType(protocol: string, name: string): boolean {
    // TargetProtocolDescriptor: AssociatedTypeNames is a rel32 at +20, names
    // separated by spaces (include/swift/ABI/Metadata.h).
    const at = this.descriptor(protocol)! + 20n;
    return (
      relativeString(at)
        .split(" ")
        .includes(name)
    );
  }

  nominal(name: string, args: readonly bigint[]): bigint {
    return entry(
      entry(this.nominals, name, () => new MetadataMap<bigint>()),
      args,
      () => {
        const descriptor = this.descriptor(name);
        if (descriptor === null) {
          if (!name.startsWith("__C.")) throw new Error(`no descriptor for type ${name}`);
          return this.imported(name.slice(4));
        }
        // ContextDescriptorKind::Protocol, swift/ABI/MetadataValues.h: `any P`.
        if ((read.u32(Number(descriptor) as Pointer, 0) & 0x1f) === 3)
          return this.existential([name]);
        return args.length > 0
          ? boundMetadata(this.rt, descriptor, args, name)
          : metadataFromDescriptor(this.rt, descriptor);
      },
    );
  }

  /** `name<each T>` for these types. A pack's length comes before the arguments,
   *  and its address stands for it (ABI/GenericContext.h, `GenericPackKind`). */
  pack(name: string, elements: readonly bigint[]): bigint {
    const pack = new BigUint64Array(elements);
    const args = new BigUint64Array([BigInt(elements.length), BigInt(ptr(pack))]);
    // The runtime keeps a copy of the pack, not this one.
    const made = this.core.swift_getGenericMetadata(
      0n,
      BigInt(ptr(args)),
      this.descriptor(name)!,
    ) as bigint;
    return pack.length === elements.length ? made : 0n;
  }

  /** ContextDescriptorFlags::isGeneric, swift/ABI/MetadataValues.h:1887. */
  isGeneric(name: string): boolean {
    const descriptor = this.descriptor(name);
    return descriptor !== null && (read.u32(Number(descriptor) as Pointer, 0) & 0x80) !== 0;
  }

  /** Whether a name is an Objective-C or Core Foundation class. */
  importsClass(name: string): boolean {
    const kind = this.imports[name];
    return kind === "class" || kind === "foreign";
  }

  /** Whether a type is one of CoreFoundation's, such as `CGColor`. */
  isForeign(name: string): boolean {
    return this.imports[name] === "foreign";
  }

  /** Metadata for a type imported from C or Objective-C. */
  private imported(name: string): bigint {
    const found = this.importedMetadata(name);
    if (found === null) throw new Error(`no loaded library describes __C.${name}`);
    return found;
  }

  /** The same, or null when no library that is loaded describes it. */
  importedMetadata(name: string): bigint | null {
    const known = this.fromImport.get(name);
    if (known !== undefined) return known;
    const found = objcClassMetadata(this.rt, name) ?? this.fromC(name) ?? this.fromClient(name);
    // A library that is opened later may have it.
    if (found !== null) this.fromImport.set(name, found);
    return found;
  }

  private readonly fromImport = new Map<string, bigint>();

  /** The compiler puts what Swift knows of a C type into each program that uses
   *  it. For those that none of Apple's libraries has, the client library is
   *  that program. */
  private fromClient(name: string): bigint | null {
    const type = this.emitted[`__C.${name}`];
    if (
      !type ||
      (type.introduced !== undefined && compareVersions(macOSVersion(), type.introduced) < 0)
    )
      return null;
    return this.rt.callAccessor(
      this.rt.dl.resolveOrThrow(this.openClient(type.client), type.symbol),
    );
  }

  /** A C type, which has no descriptor to export: Swift finds what a loaded
   *  library says of it by name. That is `So`, for the module `__C`, an
   *  identifier, and `V` for a struct (docs/ABI/Mangling.rst) or `a` for what C
   *  has as a typedef, as it does a `CGContextRef` (lib/AST/ASTMangler.cpp:3240). */
  private fromC(name: string): bigint | null {
    for (const kind of ["V", "a"]) {
      const mangled = new TextEncoder().encode(`So${name.length}${name}${kind}`);
      const found = this.rt.typeByMangledName(BigInt(ptr(mangled)), mangled.length);
      if (found) return found;
    }
    return null;
  }

  /** What a C enum or option set holds, and null for any other type. */
  rawOf(metadata: bigint): ImportedRaw | null {
    return entry(this.rawTypes, metadata, () => {
      const { module, name } = this.qualifiedName(metadata);
      return (module === "__C" ? this.raws[`__C.${name}`] : undefined) ?? null;
    });
  }

  private readonly rawTypes = new Map<bigint, ImportedRaw | null>();

  isOptionSet(metadata: bigint): boolean {
    return (
      this.rawOf(metadata)?.options ??
      (this.descriptor("Swift.OptionSet") !== null &&
        this.witness(metadata, "Swift.OptionSet") !== 0n)
    );
  }

  tuple(elements: readonly bigint[]): bigint {
    // TupleTypeFlags is the element count when there are no labels.
    return entry(
      this.tuples,
      elements,
      () =>
        this.core.swift_getTupleTypeMetadata(
          0n,
          BigInt(elements.length),
          elements.length === 0 ? 0n : BigInt(ptr(new BigUint64Array(elements))),
          0n,
          0n,
        ) as bigint,
    );
  }

  /** A tuple's elements, or null for any other type. TargetTupleTypeMetadata:
   *  the count, labels each ended by a space, then (type, offset) pairs. */
  tupleElements(metadata: bigint): { label: string; offset: bigint; metadata: bigint }[] | null {
    const [kind, count, labels] = nativeWords(metadata, 3);
    if (Number(kind) !== KIND.tuple) return null;
    const names =
      labels === 0n
        ? []
        : new CString(Number(labels) as Pointer)
            .toString()
            .split(" ");
    return Array.from({ length: Number(count) }, (_, i) => {
      const [type, offset] = nativeWords(metadata + 24n + BigInt(i * 16), 2);
      return { label: names[i] ?? "", metadata: type!, offset: offset! & 0xffffffffn };
    });
  }

  /** Any function type: they all have the same layout. */
  functionMetadata(): bigint {
    return (this.anyFunction ??= this.core.swift_getFunctionTypeMetadata0(
      ESCAPING_FUNCTION,
      this.tuple([]),
    ) as bigint);
  }

  private anyFunction: bigint | null = null;

  /** What a function type returns, or null for any other type. A function's
   *  metadata has its flags, then this (`TargetFunctionTypeMetadata`,
   *  ABI/Metadata.h:1539). */
  functionResult(metadata: bigint): bigint | null {
    const [kind, , result] = nativeWords(metadata, 3);
    return Number(kind) === KIND.function ? result! : null;
  }

  private existential(protocols: readonly string[], superclass = 0n): bigint {
    const refs = protocols
      .filter((p) => p !== "Swift.AnyObject")
      .map((p) => this.descriptor(p))
      .filter((d) => d !== null);
    const constraint =
      superclass !== 0n || protocols.some((p) => this.isClassBound(p)) ? 0n : ANY_CLASS;
    return this.core.swift_getExistentialTypeMetadata(
      constraint,
      superclass,
      BigInt(refs.length),
      refs.length === 0 ? 0n : BigInt(ptr(new BigUint64Array(refs))),
    ) as bigint;
  }

  /** Whether only classes can conform. `ProtocolContextDescriptorFlags` are the
   *  upper half of a descriptor's flags (MetadataValues.h:1904, 2119). */
  private isClassBound(protocol: string): boolean {
    if (protocol === "Swift.AnyObject" || protocol.startsWith("__C.")) return true;
    const descriptor = this.descriptor(protocol);
    return descriptor !== null && ((read.u32(Number(descriptor) as Pointer, 0) >>> 16) & 1) === 0;
  }

  isExistential(metadata: bigint): boolean {
    return Number(nativeWord(metadata)) === KIND.existential;
  }

  isEnum(metadata: bigint): boolean {
    return Number(nativeWord(metadata)) === KIND.enum;
  }

  /** The type of what an `any P` holds. Without the last argument the runtime
   *  answers with the existential itself (Casting.cpp:700). */
  held(address: bigint, metadata: bigint): bigint {
    return this.core.swift_getDynamicType(address, metadata, true) as bigint;
  }

  /**
   * Convert a value, which has to succeed: into an `any P`, or out of one. The
   * runtime knows how each kind is laid out: a class-bound one is a reference, an
   * error is a box, and any other holds its value or a box of it.
   */
  cast(to: bigint, target: bigint, from: bigint, source: bigint, take: boolean): void {
    this.core.swift_dynamicCast(
      to,
      from,
      source,
      target,
      CAST.unconditional | (take ? CAST.take : 0n),
    );
  }

  /** Convert a value that is ours, if it can be. It is gone either way. */
  tryCast(to: bigint, target: bigint, from: bigint, source: bigint): boolean {
    return this.core.swift_dynamicCast(to, from, source, target, CAST.take | CAST.destroyOnFailure);
  }

  /** `any Error`, which is what TypeScript can throw. */
  get anyError(): bigint {
    return (this.#anyError ??= this.existential(["Swift.Error"]));
  }
  #anyError: bigint | undefined;

  requireWitness(metadata: bigint, protocol: string): bigint {
    const table = this.witness(metadata, protocol);
    if (table === 0n)
      throw new Error(
        `${this.name(metadata)} does not conform to ${protocol.slice(protocol.indexOf(".") + 1)}`,
      );
    return table;
  }

  name(metadata: bigint): string {
    return swiftTypeName(this.rt, metadata);
  }

  /** The module a type is in, and its name there. `__C` holds imported types. */
  qualifiedName(metadata: bigint): { module: string; name: string } {
    const full = swiftTypeName(this.rt, metadata, true);
    const dot = full.indexOf(".");
    return { module: full.slice(0, dot), name: full.slice(dot + 1) };
  }

  /** A struct's or enum's descriptor and generic arguments. */
  private shape(
    metadata: bigint,
  ): { readonly descriptor: bigint; readonly args: readonly bigint[] } | null {
    return entry(this.shapes, metadata, () => {
      const kind = Number(nativeWord(metadata));
      if (kind !== KIND.struct && kind !== KIND.enum && kind !== KIND.optional) return null;
      const descriptor = nativeWord(metadata + 8n);
      return { descriptor, args: [...nativeWords(metadata + 16n, genericParamCount(descriptor))] };
    });
  }

  private readonly shapes = new Map<
    bigint,
    { readonly descriptor: bigint; readonly args: readonly bigint[] } | null
  >();

  /** Whether a value of type `metadata` is a `name<…>`, ignoring arguments. */
  isA(metadata: bigint, name: string): boolean {
    const entry = this.entries[name];
    if (entry || !name.startsWith("__C.")) {
      const shape = this.shape(metadata);
      if (shape) return shape.descriptor === this.descriptor(name);
      return entry?.kind === "class" && isSubclassOf(metadata, this.descriptor(name)!);
    }
    // C's own types have a descriptor in each library that uses them, and one
    // metadata. No value has a type that no loaded library describes.
    const imported = this.importedMetadata(name.slice(4));
    if (imported === null) return false;
    return (
      metadata === imported ||
      (this.imports[name] === "class" && isClass(metadata) && inheritsFrom(metadata, imported))
    );
  }

  /** Learn parameters by matching a declared type to an actual one. */
  unify(type: SwiftType, metadata: bigint, generics: Generics): void {
    if (type.k === "param") generics.set(type.depth, type.index, metadata);
    else if (type.k === "nominal" && type.args?.length && this.isA(metadata, type.name)) {
      this.arguments(metadata, type.args.length, type.name)
        .forEach((m, i) => this.unify(type.args![i]!, m, generics));
    } else if (type.k === "metatype") this.unify(type.of, metadata, generics);
    else if (type.k === "existential" && type.superclass)
      this.unify(type.superclass, metadata, generics);
    else if (type.k === "tuple" && this.isTuple(metadata)) {
      // NumElements at +8, labels at +16, then (type, offset) pairs.
      type.elements.forEach((e, i) =>
        this.unify(e, nativeWord(metadata + 24n + BigInt(i * 16)), generics),
      );
    }
  }

  /** The class called `name` that a class is or inherits from. */
  ancestor(metadata: bigint, name: string): bigint | null {
    if (name.startsWith("__C.")) return this.importedMetadata(name.slice(4));
    const descriptor = this.entries[name]?.kind === "class" ? this.descriptor(name) : null;
    return descriptor === null ? null : classWithDescriptor(metadata, descriptor);
  }

  /** A type's generic arguments, at most `count`: for an object, those of the
   *  class called `name` that its own is or inherits from. */
  arguments(metadata: bigint, count: number, name?: string): bigint[] {
    const shape = this.shape(metadata);
    if (shape) return shape.args.slice(0, count);
    const cls =
      name === undefined || name.startsWith("__C.") ? null : this.ancestor(metadata, name);
    if (cls === null) return [];
    const own = classArguments(this.descriptor(name!)!);
    return own.count === 0 ? [] : [...nativeWords(cls + own.offset, Math.min(count, own.count))];
  }
}
