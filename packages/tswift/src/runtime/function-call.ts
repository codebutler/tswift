/**
 * Calling a Swift function by name with TypeScript values.
 *
 * Arguments are written as in Swift: unlabelled ones in order, labelled ones
 * together in an object, and a trailing closure after them.
 *
 *     view.frame({ minWidth: 150 })
 *     view.overlay({ alignment: Alignment.top }, () => Text("Hi"))
 *
 * The overload is chosen by Swift's rules, from the catalog's types; a call
 * that fits none, or several equally, throws and says why.
 */
import { HeldBinding, heldValue } from "./held-binding";
import { ptr } from "bun:ffi";
import type {
  CatalogFunction,
  CatalogParam,
  FunctionCatalog,
  OverridePlace,
} from "../codegen/function-catalog";
import { typeKey, type Requirement, type SwiftType } from "../codegen/swift-type";
import { mergeCatalogs } from "./catalogs";
import { clientLibrary } from "../native-library";
import { isSwiftValueHolder, SwiftValue, toSwiftValue } from "../value";
import { createAction } from "./action-callback";
import { type AggregateMember, storeRegisters, tupleElements } from "./aggregate-abi";
import { inheritsFrom, isClass } from "./class-metadata";
import { createSwiftClosure } from "./closure";
import { isSupportedClosureArgType } from "./closure-arg-types";
import {
  enumCase,
  enumCaseKind,
  hiddenBytes,
  readFieldDescriptor,
  structMembers,
  symbolicMangledNameLength,
} from "./field-reflection";
import type { SwiftRuntime } from ".";
import { type LentPart, LentLayout } from "./lent-value";
import { entry, MetadataMap } from "./metadata-map";
import { createLendingMethod, createMethod, type Lending } from "./method-entry";
import { keepAlive, nativeBytes, nativeWord, nativeWords } from "./native-bytes";
import { compareVersions, macOSVersion } from "./os-version";
import {
  callSwiftAsync,
  callSwiftInTask,
  createAsyncClosure,
  createAsyncMethod,
  isTaskBusy,
} from "./swift-async";
import {
  Arguments,
  type ArgumentReader,
  type CallResult,
  type CallTarget,
  callSwift,
  fitRegisters,
  valueAbi,
} from "./swift-call";
import { swiftErrorOf, SwiftError } from "./swift-error";
import { createSwiftArray } from "./swift-array";
import { createSwiftString, readSwiftString } from "./swift-string";
import { Generics, TypeResolver } from "./swift-types";
import { scopedPins } from "./view-pins";
import { VWT } from "./vwt";

/** A Swift value in memory for the length of a call. */
interface Place {
  readonly address: bigint;
  readonly metadata: bigint;
  /** Whether the value is ours to destroy or give away. */
  readonly owned: boolean;
  /** Keeps `address` valid. */
  readonly memory: unknown;
}

type FunctionType = SwiftType & { readonly k: "function" };
type JSFunction = (...args: unknown[]) => unknown;

/** A type used as a value, `T.self`. */
class TypeReference {
  /** `metadata`: null while it is not known which. */
  constructor(readonly metadata: bigint | null) {}
}

/** Where the parts of a result go. A tuple's elements travel each by itself:
 *  those that go by address in their own storage, the others together, as one
 *  value (`expandIndirectResults`, lib/IRGen/GenCall.cpp:747). */
interface ResultLayout {
  readonly indirect: readonly { readonly offset: number; readonly metadata: bigint }[];
  /** How the others travel; null when they do not fit the registers, and go by
   *  address too, before the rest. */
  readonly registers: readonly AggregateMember[] | null;
  readonly direct: {
    readonly size: number;
    readonly alignment: number;
    readonly metadata: bigint;
  } | null;
  /** Each one's place in the result, and in what travels. */
  readonly parts: readonly {
    readonly to: number;
    readonly from: number;
    readonly metadata: bigint;
  }[];
}

/** Whether no part of a result goes where the register for results says: one
 *  that does is all there is (lib/IRGen/GenCall.cpp:711, 1116). */
const isSplit = ({ indirect, registers }: ResultLayout): boolean =>
  indirect.length > 1 || (registers !== null && registers.length > 0);

/** An error of a type that the declaration names, `throws(E)`. The register for
 *  errors only says that there is one. */
interface Thrown {
  readonly metadata: bigint;
  /** Those of the result, which there is none of then; null when it is written
   *  where the caller says. */
  readonly registers: readonly AggregateMember[] | null;
}

/** What a call gives: for an async function, once it is done. */
export type Returned = SwiftValue | undefined | Promise<SwiftValue | undefined>;

/** What each closure without arguments did when asked for its type: run again,
 *  one gives the value or throws. */
type Samples = Map<unknown, () => unknown>;

/** One call in progress. */
interface Call {
  readonly self?: SwiftValue | undefined;
  /** The class a static member is called on, if not the one that has it. */
  readonly type?: bigint | undefined;
  /** A class whose own function it is to be, though the object's overrides it:
   *  what `super` is. */
  readonly above?: bigint | undefined;
  /** What is called, if that is not the function itself. */
  readonly closure?: { readonly function: bigint; readonly context: bigint } | undefined;
  /** Generic arguments written out, `Type<A, B>(…)`. */
  readonly typeArgs?: readonly (bigint | null)[] | undefined;
  readonly samples: Samples;
}

/** An argument that is lent to TypeScript: one that is `inout`, or a closure
 *  that must not escape. */
interface Reference {
  readonly object: object;
  /** The call is over, and the value is Swift's again. */
  readonly end: () => void;
}

/** What Swift calls and TypeScript answers: a closure, or a method of a class. */
interface Answering {
  /** In the order they are passed. */
  readonly params: readonly SwiftType[];
  /** Those that Swift gives away. */
  readonly consumes?: readonly number[];
  readonly result: SwiftType;
  readonly throws?: true;
  readonly thrown?: SwiftType;
  readonly async?: true;
  readonly nonsending?: true;
  /** How many words follow the arguments that are not TypeScript's concern. */
  readonly hidden?: number;
}

/** The same with its types known: how to read a call, and leave what comes of
 *  it. In this order. */
interface Answer {
  readonly layout: ResultLayout | null;
  /** The size of what goes where the register for results says. */
  readonly size: number;
  /** Where Swift wants results that are not in registers. */
  places(call: ArgumentReader): readonly bigint[];
  receive(call: ArgumentReader, references: Reference[]): unknown[];
  /** Where Swift wants an error that is not in registers. */
  errorAt(call: ArgumentReader): bigint | null;
  give(call: ArgumentReader, to: readonly bigint[], returned: unknown): void;
  /** Throws what Swift cannot be given, having zeroed its result. */
  fail(call: ArgumentReader, to: readonly bigint[], error: unknown, errorTo: bigint | null): void;
}

/** What a class points to for one of its methods. */
export interface Implementation {
  /** Which word of the class. */
  readonly slot: number;
  readonly code: bigint;
}

/** TypeScript's function for a method, given the object or the class. Without
 *  one, `undefined` is what the superclass has. */
export type MethodBody = (self: bigint, args: readonly unknown[]) => unknown;

/** Why something does not fit. Most overloads that are tried do not, and most
 *  calls fit one of the others, so it is put in words only when asked. */
type Why = () => string;

/** What a function's declaration says, as each call of it needs it. */
interface Facts {
  /** Why this system does not have it. */
  readonly missing: Why | null;
  readonly labels: ReadonlyMap<string, number>;
  readonly isVariadic: boolean;
  /** The parameters that a requirement says are one type. */
  readonly fixed: ReadonlySet<string>;
  /** Types that a requirement says are the same, each way round. */
  readonly equal: readonly (readonly [SwiftType, SwiftType])[];
  /** Those of them that say what an associated type is. */
  readonly members: readonly (Requirement & { readonly k: "same" })[];
  /** The generic parameter it only passes on from its closure. */
  readonly carried: string | null;
  /** What its `some P` is, by its generic parameters. */
  readonly opaque: MetadataMap<bigint>;
  /** What the type of the value it is called on says. */
  readonly on: Map<bigint, Receiver>;
}

/** What a function's generic parameters are, and what it asks of them, as far
 *  as the type of the value it is called on says. */
interface Receiver {
  readonly generics: Generics;
  /** The same, with what its requirements add. */
  readonly bound: Generics;
  readonly unmet: Why | null;
}

interface Bound {
  readonly fn: CatalogFunction;
  /** One per parameter; a missing one takes its default. */
  readonly given: ReadonlyMap<number, unknown>;
  readonly score: readonly number[];
}

// ── Scalars ─────────────────────────────────────────────────────

interface Scalar {
  readonly size: number;
  readonly accepts: (value: unknown) => boolean;
  readonly write: (view: DataView, value: never) => void;
  readonly read: (view: DataView) => unknown;
}

const integer = (bits: 8 | 16 | 32 | 64, signed: boolean): Scalar => {
  const wrap = signed ? BigInt.asIntN : BigInt.asUintN;
  return {
    size: bits / 8,
    accepts: (v) =>
      typeof v === "bigint"
        ? wrap(bits, v) === v
        : typeof v === "number" && Number.isInteger(v) && wrap(bits, BigInt(v)) === BigInt(v),
    write: (view, v: number | bigint) => {
      for (let i = 0, rest = BigInt.asUintN(bits, BigInt(v)); i < bits / 8; i++, rest >>= 8n)
        view.setUint8(i, Number(rest & 0xffn));
    },
    read: (view) => {
      let v = 0n;
      for (let i = bits / 8 - 1; i >= 0; i--) v = (v << 8n) | BigInt(view.getUint8(i));
      const n = Number(wrap(bits, v));
      return Number.isSafeInteger(n) ? n : wrap(bits, v);
    },
  };
};
const isNumber = (v: unknown): boolean => typeof v === "number";
const DOUBLE: Scalar = {
  size: 8,
  accepts: isNumber,
  write: (view, v: number) => view.setFloat64(0, v, true),
  read: (view) => view.getFloat64(0, true),
};

/** Swift's types for JavaScript's primitives. */
const SCALARS: Readonly<Record<string, Scalar>> = {
  "Swift.Bool": {
    size: 1,
    accepts: (v) => typeof v === "boolean",
    write: (view, v: boolean) => view.setUint8(0, v ? 1 : 0),
    read: (view) => (view.getUint8(0) & 1) === 1,
  },
  "Swift.Double": DOUBLE,
  "CoreGraphics.CGFloat": DOUBLE,
  "Swift.Float": {
    size: 4,
    accepts: isNumber,
    write: (view, v: number) => view.setFloat32(0, v, true),
    read: (view) => view.getFloat32(0, true),
  },
  "Swift.Int": integer(64, true),
  "Swift.UInt": integer(64, false),
  "Swift.Int64": integer(64, true),
  "Swift.UInt64": integer(64, false),
  "Swift.Int32": integer(32, true),
  "Swift.UInt32": integer(32, false),
  "Swift.Int16": integer(16, true),
  "Swift.UInt16": integer(16, false),
  "Swift.Int8": integer(8, true),
  "Swift.UInt8": integer(8, false),
};

/** The type a JavaScript value has in Swift when nothing asks for another. An
 *  overload that takes it as that type is preferred, as for a literal:
 *  SK_NonDefaultLiteral, swift-source/include/swift/Sema/Score.h:59. */
const LITERALS: Readonly<Record<string, string>> = {
  string: "Swift.String",
  boolean: "Swift.Bool",
  number: "Swift.Double",
  bigint: "Swift.Int",
};

/** What each kind of string literal is made from. */
const STRING_LITERALS = {
  stringLiteral: "Swift.String",
  extendedGraphemeClusterLiteral: "Swift.Character",
} as const;

const OPTIONAL = "Swift.Optional";
const CHARACTER = "Swift.Character";
const SET = "Swift.Set";
const STATIC_STRING = "Swift.StaticString";

/** The text of every `StaticString` made. Swift keeps their address forever. */
const literals = new Map<string, Uint8Array>();
const BINDING = "SwiftUI.Binding";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && !isSwiftValueHolder(value);
}

/** Whether TypeScript may write a struct as an object of its fields: C structs,
 *  and the two ranges, whose fields are what a range literal gives. */
function isFieldwise(name: string): boolean {
  return name.startsWith("__C.") || name === "Swift.ClosedRange" || name === "Swift.Range";
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Whether a string is what Swift calls one `Character`. */
function isCharacter(value: string): boolean {
  const all = graphemes.segment(value)[Symbol.iterator]();
  return all.next().done === false && all.next().done === true;
}

/** What `T...` takes several of, or null for any other parameter. */
function variadicElement(type: SwiftType): SwiftType | null {
  return type.k === "nominal" && type.variadic ? type.args![0]! : null;
}

/** Two-way access to a value, however it was made. `type` says what it holds
 *  when a value alone cannot: nothing, at first. */
function isBinding(value: unknown): value is { value: unknown; readonly type?: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    !isSwiftValueHolder(value) &&
    !(value instanceof SwiftValue)
  );
}

function optionalOf(type: SwiftType): SwiftType | null {
  return type.k === "nominal" && type.name === OPTIONAL ? type.args![0]! : null;
}

/** What `condition && content` gives when there is nothing. */
function isMissing(value: unknown): value is null | undefined | false {
  return value === null || value === undefined || value === false;
}

/** Whether a property's value is TypeScript's own, which cannot be called: a
 *  function of the same name is then `$name`. */
export function isPlainResult(type: SwiftType): boolean {
  return (
    type.k !== "opaque" &&
    type.k !== "self" &&
    !(
      type.k === "nominal" &&
      !(type.name in SCALARS) &&
      type.name !== "Swift.String" &&
      type.name !== OPTIONAL &&
      !type.name.startsWith("__C.")
    )
  );
}

/** What a call that does not wait has returned. */
export function now(returned: Returned): SwiftValue | undefined {
  if (returned instanceof Promise)
    throw new TypeError("an async function's result is needed at once here");
  return returned;
}

const AsyncFunction = (async () => {}).constructor;

/** Run `body` now and hand its result, or what it threw, on later. */
function attempt(body: () => unknown): () => unknown {
  try {
    const value = body();
    return () => value;
  } catch (e) {
    return () => {
      throw e;
    };
  }
}

/** The generic parameter a function only passes on from its closure, as
 *  `withAnimation<Result>(_ body: () -> Result) -> Result` does. Nothing is
 *  known of such a value, so whatever the closure gives is what comes back.
 *  `returning: Result.Type = Result.self` tells it, when it is given. */
function carriedResult(fn: CatalogFunction): string | null {
  if (fn.result.k !== "param") return null;
  const key = keyOf(fn.result);
  if (fn.requirements.some((r) => keyOf(r.type).includes(key))) return null;
  const users = fn.params.filter(
    (p) =>
      !(p.default && p.type.k === "metatype" && keyOf(p.type.of) === key) &&
      JSON.stringify(p.type)
        .includes(
          JSON.stringify(fn.result)
            .slice(1, -1),
        ),
  );
  const only =
    users.length > 0 &&
    users.every((p) => {
      const f = functionType(p.type);
      return (
        f !== null &&
        keyOf(f.result) === key &&
        f.params.every(
          (q) =>
            !JSON.stringify(q)
              .includes(
                JSON.stringify(fn.result)
                  .slice(1, -1),
              ),
        )
      );
    });
  return only ? key : null;
}

function functionType(type: SwiftType): FunctionType | null {
  const inner = optionalOf(type) ?? type;
  return inner.k === "function" ? inner : null;
}

const keys = new WeakMap<SwiftType, string>();

/** `typeKey`, once for each place a type is written. */
function keyOf(type: SwiftType): string {
  return entry(keys, type, () => typeKey(type));
}

const isVoid = (type: SwiftType): boolean => type.k === "tuple" && type.elements.length === 0;

/** A type as an error names it. */
function shortType(type: SwiftType): string {
  return typeKey(type).replace(/\bT(\d)_(\d+)\b/g, (_, d: string, i: string) =>
    d === "0" && i === "0" ? "Self" : `T${i}`,
  );
}

function describe(fn: CatalogFunction): string {
  return `${
    fn.kind === "getter"
      ? ""
      : `(${fn.params
          .map((p) => `${p.label || "_"}: ${shortType(p.type)}${p.default ? " = …" : ""}`)
          .join(", ")})`
  }`;
}

// ── The library ─────────────────────────────────────────────────

/** How values other than Swift's own cross over. */
export interface FunctionLibraryOptions {
  /** What a Swift value given to TypeScript is wrapped in. */
  readonly wrap?: (value: SwiftValue) => unknown;
  /** The Swift value standing for a TypeScript object, if there is one. */
  readonly box?: (value: object) => SwiftValue | null;
  /** The metadata of what `box` makes for a class's objects. */
  readonly boxType?: (cls: object) => bigint | null;
  /** The TypeScript object a boxed value stands for. */
  readonly unbox?: (address: bigint, metadata: bigint) => { readonly value: unknown } | null;
}

interface CStructField {
  readonly name: string;
  readonly offset: number;
  readonly metadata: bigint;
}

/** A Swift library that is not Apple's, as `tswift` describes it. */
export interface SwiftLibrary {
  readonly module: string;
  readonly dylib: string;
  /** Its client library, if it needs one. */
  readonly client?: string;
  readonly catalog: FunctionCatalog;
}

export class FunctionLibrary {
  readonly types: TypeResolver;
  private readonly libraries: bigint[];
  /** The client libraries that are not of the package. */
  private readonly clients = new Map<string, string>();
  private readonly addresses = new Map<string, bigint>();
  private readonly scalars = new Map<bigint, Scalar>();
  private readonly string: bigint;
  private readonly character: bigint;

  constructor(
    readonly rt: SwiftRuntime,
    private catalog: FunctionCatalog,
    private readonly options: FunctionLibraryOptions = {},
  ) {
    this.types = new TypeResolver(
      rt,
      catalog.descriptors,
      catalog.imported,
      catalog.raws,
      catalog.emitted,
      (module) => this.clientOf(module),
    );
    this.libraries = catalog.frameworks.map((f) => rt.dl.openFramework(f));
    for (const [name, scalar] of Object.entries(SCALARS)) {
      if (this.types.descriptor(name) !== null)
        this.scalars.set(this.types.nominal(name, []), scalar);
    }
    this.string = this.types.nominal("Swift.String", []);
    this.character = this.types.nominal(CHARACTER, []);
  }

  /** Add a library that is not Apple's. */
  add({ module, dylib, client, catalog }: SwiftLibrary): void {
    this.libraries.push(this.rt.dl.registerModule(module, dylib));
    if (client !== undefined) this.clients.set(module, client);
    this.catalog = mergeCatalogs(this.catalog, catalog);
    this.types.extend(this.catalog);
    for (const known of [this.byMember, this.memberCache, this.literalInits]) known.clear();
    this.facts = new WeakMap();
    this.contexts = null;
  }

  /** A type, to pass where Swift takes `T.self`: with its arguments, if it is
   *  generic. */
  type(name: string, args: readonly bigint[] = []): TypeReference {
    const type: SwiftType = { k: "nominal", name };
    const metadata =
      args.length > 0
        ? this.types.nominal(name, args)
        : this.types.metadata(type, new Generics([]));
    if (metadata === null) throw new TypeError(`${name} is generic`);
    return new TypeReference(metadata);
  }

  /** A type's metadata, or null for a protocol, a module, or a generic type
   *  without its arguments. */
  knownType(name: string, args: readonly bigint[]): bigint | null {
    const kind = this.catalog.descriptors[name]?.kind;
    if (
      kind === undefined &&
      this.catalog.imported[name] !== undefined &&
      this.catalog.imported[name] !== "protocol"
    ) {
      return this.types.importedMetadata(name.slice("__C.".length));
    }
    if (kind === undefined || kind === "protocol" || !this.types.isAvailable(name)) return null;
    return args.length > 0
      ? this.types.nominal(name, args)
      : this.types.metadata({ k: "nominal", name }, new Generics([]));
  }

  private clientOf(module: string): bigint {
    return this.rt.dl.open(this.clients.get(module) ?? clientLibrary(module));
  }

  /** Where a function, or what belongs to it, is. */
  private address({ client }: Pick<CatalogFunction, "client">, symbol: string): bigint {
    let address = this.addresses.get(symbol) ?? 0n;
    for (const library of client === undefined ? this.libraries : [this.clientOf(client)]) {
      if (address !== 0n) break;
      address = this.rt.dl.resolve(library, symbol);
    }
    if (address === 0n)
      throw new Error(
        `${symbol} is not in ${client === undefined ? this.catalog.frameworks.join(", ") : `the client library of ${client}`}`,
      );
    this.addresses.set(symbol, address);
    return address;
  }

  /** What a call goes to: the code, or for an async function what describes it. */
  private entryOf(fn: CatalogFunction, { above, closure }: Call): bigint {
    if (closure) return closure.function;
    if (above === undefined || !fn.open?.method)
      return this.address(fn, fn.async ? `${fn.symbol}Tu` : fn.symbol);
    return this.lookUp(fn.open.method, fn, above);
  }

  /** What a class points to for a method that `fn`'s class declares. */
  private lookUp({ symbol }: OverridePlace, { context }: CatalogFunction, cls: bigint): bigint {
    return this.types.core.swift_lookUpClassMethod(
      cls,
      this.address({}, symbol),
      this.types.descriptor(context)!,
    ) as bigint;
  }

  /** Copy what a coroutine lends, and let it end. */
  private borrowLent(
    fn: CatalogFunction,
    target: CallTarget,
    args: Arguments,
    buffer: BigUint64Array,
    generics: Generics,
  ): SwiftValue {
    const metadata = this.types.metadata(fn.result, generics, fn.requirements)!;
    const { banks } = callSwiftInTask(target, args);
    let resume = 0n;
    const value = SwiftValue.initialized(metadata, this.rt, (to) => {
      resume = this.lentLayout(fn.result, metadata)
        .layout.read(banks, ({ offset }, from) => {
          const at = typeof from === "bigint" ? from : BigInt(ptr(from));
          const type = this.lentLayout(fn.result, metadata)
            .types.get(offset)!;
          VWT.of(type)
            .initializeWithCopy(to + BigInt(offset), at, type);
          keepAlive(from);
        });
    });
    callSwiftInTask(
      { function: resume },
      new Arguments()
        .word(BigInt(ptr(buffer)))
        .word(0n),
    );
    keepAlive(buffer);
    return value;
  }

  /** How a coroutine returns a value that it lends: a tuple's elements each by
   *  itself. */
  private lentLayout(
    type: SwiftType,
    metadata: bigint,
  ): { readonly layout: LentLayout; readonly types: ReadonlyMap<number, bigint> } {
    // One without a size is not there, and could be where another is.
    const parts = this.leaves(type, metadata)
      .filter((l) => VWT.of(l.metadata).size > 0);
    return {
      layout: new LentLayout(
        parts.map((l): LentPart => {
          const { size, registers } = valueAbi(this.rt, l.metadata);
          return { offset: l.offset, size, registers: this.byAddress(l.type) ? null : registers };
        }),
      ),
      types: new Map(parts.map((l) => [l.offset, l.metadata])),
    };
  }

  has(context: string, name: string): boolean {
    return this.catalog.functions[context]?.[name] !== undefined;
  }

  /** Call `context.name` with arguments written as in Swift. Returns the
   *  result, or undefined for `Void`. */
  call(
    context: string,
    name: string,
    args: readonly unknown[],
    self?: SwiftValue,
    typeArgs?: readonly (bigint | null)[],
    type?: bigint,
    above?: bigint,
  ): Returned {
    // `SymbolVariants.fill` is a value, `.fill` of one a member of the same name.
    return this.callAny(
      context,
      name,
      args,
      self,
      typeArgs,
      (f) => !f.internal && (self !== undefined || !f.self || f.self === "metatype"),
      type,
      above,
    );
  }

  /** `call`, of a function whose result is needed at once. */
  private callNow(
    context: string,
    name: string,
    args: readonly unknown[],
    self?: SwiftValue,
    typeArgs?: readonly (bigint | null)[],
  ): SwiftValue | undefined {
    return now(this.callAny(context, name, args, self, typeArgs));
  }

  /** `call`, reaching what only Swift's own bodies may. */
  private callAny(
    context: string,
    name: string,
    args: readonly unknown[],
    self?: SwiftValue,
    typeArgs?: readonly (bigint | null)[],
    allowed: (fn: CatalogFunction) => boolean = () => true,
    on?: bigint,
    above?: bigint,
  ): Returned {
    const overloads = this.catalog.functions[context]?.[name]?.filter(allowed);
    if (!overloads) {
      const type = self ? null : this.enumType(context, typeArgs);
      const made =
        type &&
        this.enumCase(
          type,
          name,
          args.length > 0 || this.catalog.cases[context]?.[name] ? args : null,
          context,
        );
      if (made) return this.keep(made);
      if (!self && type === null && this.enumCaseKind(context, name) !== null)
        throw this.unspecialized(context, name);
      throw new TypeError(`${context} has no function ${name}`);
    }
    const call: Call = { samples: new Map(), self, typeArgs, type: on, above };
    const title = name === "init" ? context.slice(context.lastIndexOf(".") + 1) : `.${name}`;
    const { fn, given } = this.choose(title, overloads, args, call);
    return this.invoke(fn, given, call);
  }

  /** Every overload of `name` a value has: its type's own first, then those
   *  of the protocols it conforms to. */
  members(value: SwiftValue, name: string): readonly CatalogFunction[] {
    return this.typeMembers(value.metadata, name);
  }

  /** The same, by the value's type. */
  typeMembers(type: bigint, name: string): readonly CatalogFunction[] {
    return entry(
      entry(this.memberCache, name, () => new Map<bigint, readonly CatalogFunction[]>()),
      type,
      () => {
        const contexts = this.declaring(name)
          .map((c) => ({ c, protocol: this.isProtocol(c) }))
          .filter(({ c, protocol }) =>
            protocol ? this.types.witness(type, c) !== 0n : this.types.isA(type, c),
          )
          .sort((a, b) => Number(a.protocol) - Number(b.protocol));
        return contexts.flatMap(({ c }) =>
          this.catalog.functions[c]![name]!.filter((f) => !f.isStatic && !f.internal),
        );
      },
    );
  }

  private readonly byMember = new Map<string, string[]>();
  private readonly memberCache = new Map<string, Map<bigint, readonly CatalogFunction[]>>();
  private facts = new WeakMap<CatalogFunction, Facts>();

  private factsOf(fn: CatalogFunction): Facts {
    return entry(this.facts, fn, () => ({
      missing:
        fn.introduced && compareVersions(macOSVersion(), fn.introduced) < 0
          ? () => `needs macOS ${fn.introduced}`
          : null,
      labels: new Map(
        fn.params.flatMap((p, i): [string, number][] => (p.label ? [[p.label, i]] : [])),
      ),
      isVariadic: fn.params.some((p) => variadicElement(p.type)),
      fixed: new Set(
        fn.requirements.flatMap((r) =>
          r.k === "same" && r.to.k !== "param" && r.to.k !== "member" ? [keyOf(r.type)] : [],
        ),
      ),
      equal: [...fn.requirements, ...(fn.learned ?? [])].flatMap((r) =>
        r.k === "same"
          ? ([
              [r.type, r.to],
              [r.to, r.type],
            ] as const)
          : r.k === "superclass"
            ? ([[r.to, r.type]] as const)
            : [],
      ),
      members: [...fn.requirements, ...(fn.learned ?? [])]
        .filter((r) => r.k === "same")
        .filter((r) => r.type.k === "member" || r.to.k === "member"),
      carried: carriedResult(fn),
      opaque: new MetadataMap(),
      on: new Map(),
    }));
  }

  /** Read a member property of a value, not calling a function of its name. */
  read(self: SwiftValue, name: string, above?: bigint): Returned {
    return this.callMember(
      self,
      name,
      [],
      this.members(self, name)
        .filter((f) => f.kind === "getter"),
      above,
    );
  }

  /** `a == b`, through their type's conformance to `Equatable`. */
  equal(a: SwiftValue, b: SwiftValue): boolean {
    if (a.metadata !== b.metadata) return false;
    const witness = this.types.witness(a.metadata, "Swift.Equatable");
    if (witness === 0n) throw new TypeError(`${this.types.name(a.metadata)} is not Equatable`);
    // The one requirement, after the table's conformance descriptor. A witness
    // takes `Self`'s metadata and table last (GenProto.cpp:4332-4345).
    const args = new Arguments();
    for (const word of [a.ptr, b.ptr, a.metadata, witness]) args.word(word);
    const { banks } = callSwift({ function: nativeWords(witness, 2)[1]!, self: a.metadata }, args);
    return (banks[0]! & 1) === 1;
  }

  isEquatable(value: SwiftValue): boolean {
    return this.types.witness(value.metadata, "Swift.Equatable") !== 0n;
  }

  private unspecialized(context: string, name: string): TypeError {
    const leaf = context.slice(context.lastIndexOf(".") + 1);
    return new TypeError(
      `${context} is generic: say what it is of, as in specialized(${leaf}, …).${name}`,
    );
  }

  /** Read a type's own property. */
  readStatic(
    context: string,
    name: string,
    typeArgs?: readonly bigint[],
    type?: bigint,
    above?: bigint,
  ): Returned {
    if (!typeArgs?.length && !this.isProtocol(context) && this.types.isGeneric(context)) {
      // Nothing else says it, but one that is only for a certain type.
      const [only, ...others] = this.statics(context, name)
        .filter((f) => f.kind === "getter");
      const isSaid =
        only &&
        others.length === 0 &&
        only.generics.every((n, depth) =>
          Array.from({ length: n })
            .every((_, i) =>
              this.factsOf(only)
                .fixed.has(`T${depth}_${i}`),
            ),
        );
      if (!isSaid) throw this.unspecialized(context, name);
    }
    return this.callAny(
      context,
      name,
      [],
      undefined,
      typeArgs,
      (f) => f.kind === "getter" && f.isStatic === true && !f.internal,
      type,
      above,
    );
  }

  /** Call a member of a value, wherever it is declared. `above`: as this class,
   *  which the object's inherits from, has it. */
  callMember(
    self: SwiftValue,
    name: string,
    args: readonly unknown[],
    overloads = this.members(self, name),
    above?: bigint,
  ): Returned {
    if (overloads.length === 0)
      throw new TypeError(`${this.types.name(self.metadata)} has no ${name}`);
    // Swift's compiler refuses overlapping uses of a variable (SE-0176).
    const changing = this.changing.get(self.ptr);
    if (changing !== undefined)
      throw new TypeError(
        `.${changing} has not returned, and it changes what .${name} is called on: await it first`,
      );
    const call: Call = { samples: new Map(), self, above };
    const { fn, given } = this.choose(`.${name}`, overloads, args, call);
    // Outside of the closure's task, `TaskGroup.addTask` has no parent to give.
    if (fn.mutating && this.lentToTask.has(self) && isTaskBusy()) {
      throw new TypeError(
        `.${name} changes an argument of an async closure, which has called an async function and not awaited it: await that first`,
      );
    }
    const result = this.invoke(fn, given, call);
    if (!fn.mutating || !(result instanceof Promise)) return result;
    this.changing.set(self.ptr, name);
    return result.finally(() => {
      this.changing.delete(self.ptr);
    });
  }

  /** The values that async functions which have not returned are changing, and
   *  the names of those. */
  private readonly changing = new Map<bigint, string>();
  /** The `inout` arguments of async closures, whose tasks may change them. */
  private readonly lentToTask = new WeakSet<SwiftValue>();

  /** Assign a property of a value. */
  assign(self: SwiftValue, name: string, value: unknown, above?: bigint): void {
    void this.callMember(self, `${name}=`, [value], undefined, above);
  }

  /** The static members of this name that a type has from its superclasses,
   *  nearest first, and from protocols. `typeArgs` are those of `context`. */
  inheritedStatics(
    type: bigint,
    name: string,
  ): {
    readonly context: string;
    readonly typeArgs: readonly bigint[];
    readonly functions: readonly CatalogFunction[];
  }[] {
    const all = this.declaring(name);
    const classes = all
      .filter((c) => !this.isProtocol(c) && this.types.isA(type, c))
      .flatMap((context) => {
        const functions = this.statics(context, name)
          .filter((f) => f.self === "metatype");
        return functions.length > 0
          ? [{ context, typeArgs: this.types.arguments(type, Infinity, context), functions }]
          : [];
      })
      .sort((a, b) => (this.types.isA(this.types.ancestor(type, a.context)!, b.context) ? -1 : 1));
    return [
      ...classes,
      ...all
        .filter((c) => this.isProtocol(c) && this.types.witness(type, c) !== 0n)
        .flatMap((protocol) => {
          const generics = new Generics([1]);
          generics.set(0, 0, type);
          const functions = this.statics(protocol, name)
            .filter((f) => f.self === "metatype" && this.unmetByContext(f, generics) === null);
          return functions.length > 0 ? [{ context: protocol, typeArgs: [type], functions }] : [];
        }),
    ];
  }

  /** Throw if a generic type without its arguments has this static member from
   *  a protocol: it takes them to call it. */
  requireArguments(context: string, name: string): void {
    if (
      this.catalog.conforming[context]?.some((p) =>
        this.statics(p, name)
          .some((f) => f.self === "metatype"),
      )
    )
      throw this.unspecialized(context, name);
  }

  /** Throw if a protocol that a type conforms to has this static member, but
   *  only for some that do, as `SIMD.zero` is for numbers. */
  requireContext(type: bigint, name: string): void {
    for (const protocol of this.declaring(name)
      .filter((c) => this.isProtocol(c) && this.types.witness(type, c) !== 0n)) {
      for (const fn of this.statics(protocol, name)) {
        const generics = new Generics([1]);
        generics.set(0, 0, type);
        const why = fn.self === "metatype" ? this.unmetByContext(fn, generics) : null;
        if (why) throw new TypeError(`.${name}: ${why()}`);
      }
    }
  }

  /** Swift's `\Root.name`: a key path of one of a type's properties, or of
   *  the value itself, `\Root.self`. */
  keyPath(root: bigint, name: string): SwiftValue {
    const { paths, selfPath } = this.catalog;
    const made =
      name === "self" && selfPath
        ? now(
            this.invoke(selfPath, new Map([[0, new TypeReference(root)]]), { samples: new Map() }),
          )
        : this.pathOf(root, name, paths);
    if (!made)
      throw new TypeError(
        `${this.types.name(root)} has no property ${name} that a key path can name`,
      );
    // It is declared as any key path, and its class says which kind it is.
    const object = nativeWord(made.ptr);
    const metadata = this.types.core.swift_getObjectType(object) as bigint;
    return this.keep(this.copy({ address: made.ptr, metadata, owned: false, memory: made }));
  }

  /** The key path from the declaration closest to a type: its own, then its
   *  superclass's, then a protocol's before that of one it refines. */
  private pathOf(
    root: bigint,
    name: string,
    paths: FunctionCatalog["paths"],
  ): SwiftValue | undefined {
    const declared = Object.keys(paths)
      .flatMap((context) => {
        const overloads = paths[context]![name];
        if (!overloads || !this.types.isAvailable(context)) return [];
        const isProtocol = this.isProtocol(context);
        if (isProtocol ? this.types.witness(root, context) === 0n : !this.types.isA(root, context))
          return [];
        const call: Call = {
          samples: new Map(),
          typeArgs: isProtocol ? [root] : this.types.arguments(root, Infinity, context),
        };
        return overloads.some((fn) => typeof this.bind(fn, [], call) !== "function")
          ? [{ context, overloads, call }]
          : [];
      });
    const closer = (a: string, b: string): boolean =>
      this.isProtocol(b)
        ? !this.isProtocol(a) || (this.catalog.refines[a]?.includes(b) ?? false)
        : !this.isProtocol(a) && this.types.isA(this.types.ancestor(root, a) ?? root, b);
    const [best] = declared.filter((a) =>
      declared.every((b) => a === b || closer(a.context, b.context)),
    );
    if (declared.length === 0) return undefined;
    const title = `\\${this.types.name(root)}.${name}`;
    if (!best)
      throw new TypeError(
        `${title} is ambiguous between ${declared.map((d) => d.context).join(" and ")}`,
      );
    const { fn, given } = this.choose(title, best.overloads, [], best.call);
    return now(this.invoke(fn, given, best.call));
  }

  /** The types and protocols with a member of this name. */
  declaring(name: string): string[] {
    if (this.byMember.size === 0) {
      for (const [context, functions] of Object.entries(this.catalog.functions)) {
        for (const n of Object.keys(functions))
          this.byMember.set(n, [...(this.byMember.get(n) ?? []), context]);
      }
    }
    return (this.byMember.get(name) ?? []).filter((c) => this.types.isAvailable(c));
  }

  /** Metadata for an enum, if every argument it takes is known. */
  private enumType(context: string, typeArgs: readonly (bigint | null)[] = []): bigint | null {
    if (this.catalog.descriptors[context]?.kind !== "enum") return null;
    const args = typeArgs.filter((a) => a !== null);
    return args.length > 0
      ? this.types.nominal(context, args)
      : this.types.metadata({ k: "nominal", name: context }, new Generics([]));
  }

  /** Whether an enum has this case, and whether it carries anything. */
  enumCaseKind(context: string, name: string): "plain" | "payload" | null {
    const descriptor =
      this.catalog.descriptors[context]?.kind === "enum" ? this.types.descriptor(context) : null;
    const kind = descriptor === null ? null : enumCaseKind(descriptor, name);
    const introduced = this.catalog.caseVersions[context]?.[name];
    if (
      kind === null &&
      introduced !== undefined &&
      compareVersions(macOSVersion(), introduced) < 0
    )
      throw new Error(`${context}.${name} needs macOS ${introduced}`);
    return kind;
  }

  /** A call's result as TypeScript sees it. */
  take(result: unknown): unknown {
    if (result instanceof Promise) return result.then((r: unknown) => this.take(r));
    if (!(result instanceof SwiftValue)) return result;
    const { ptr: address, metadata } = result;
    const converted =
      this.isConverted(metadata) || (this.options.unbox?.(address, metadata) ?? null) !== null;
    if (this.options.wrap && !converted) return this.options.wrap(result);
    const value = this.toJS(address, metadata);
    result.destroy();
    return value;
  }

  /** Whether a type's values become something other than Swift values here. */
  private isConverted(metadata: bigint): boolean {
    return entry(
      this.converted,
      metadata,
      () =>
        this.scalars.has(metadata) ||
        metadata === this.string ||
        metadata === this.character ||
        this.types.isA(metadata, OPTIONAL) ||
        this.types.isTuple(metadata) ||
        this.types.isExistential(metadata) ||
        this.cStructFields(metadata) !== null,
    );
  }

  private readonly converted = new Map<bigint, boolean>();

  /** What is static in a type or protocol, or belongs to a module. */
  statics(context: string, name: string): readonly CatalogFunction[] {
    return (
      this.catalog.functions[context]?.[name]?.filter(
        (f) => (f.isStatic || f.self === undefined) && !f.internal,
      ) ?? []
    );
  }

  /** Whether anything is declared in, or under, this name. */
  isContext(name: string): boolean {
    this.contexts ??= new Set(
      [...Object.keys(this.catalog.functions), ...Object.keys(this.catalog.descriptors)].flatMap(
        (c) =>
          c
            .split(".")
            .map((_, i, path) =>
              path
                .slice(0, i + 1)
                .join("."),
            ),
      ),
    );
    return this.contexts.has(name);
  }

  private contexts: Set<string> | null = null;

  /** The Swift value a TypeScript value is, or stands for. */
  private swift(value: unknown): SwiftValue | null {
    if (value instanceof SwiftValue) return value;
    if (isSwiftValueHolder(value)) return toSwiftValue(value);
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      isPlainObject(value) ||
      isBinding(value)
    )
      return null;
    return this.options.box?.(value) ?? null;
  }

  /** The metadata a value naming a type carries: a generated type, a class
   *  written in TypeScript, or the JavaScript constructor of a primitive. */
  private namedType(value: unknown): bigint | string | null {
    if (value === String) return "Swift.String";
    if (value === Boolean) return "Swift.Bool";
    if (value === Number) return "Swift.Double";
    if (value === BigInt) return "Swift.Int";
    if (value instanceof TypeReference) return value.metadata;
    if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
    if ("metadata" in value) return typeof value.metadata === "bigint" ? value.metadata : null;
    return this.options.boxType?.(value) ?? null;
  }

  /** The metadata of a type written as a value. */
  typeNamed(value: unknown): bigint {
    const named = this.namedType(value);
    if (named === null) throw new TypeError(`${this.describeValue(value)} is not a type`);
    return typeof named === "string" ? this.types.nominal(named, []) : named;
  }

  /** A TypeScript value as the Swift value it is by itself, as in `Any`. */
  value(value: unknown): SwiftValue {
    const metadata = this.naturalType(value);
    if (metadata === null)
      throw new TypeError(`${this.describeValue(value)} is not a value Swift can hold`);
    return this.swift(value) ?? this.keep(this.placeAs(metadata, value));
  }

  /** Put a TypeScript value where Swift expects one of this type. */
  write(address: bigint, metadata: bigint, value: unknown): void {
    scopedPins(() => {
      this.moveTo(address, this.placeAs(metadata, value));
    });
  }

  /** The type of an optional of this one. */
  optionalOf(wrapped: bigint): bigint {
    return this.types.isA(wrapped, OPTIONAL) ? wrapped : this.types.nominal(OPTIONAL, [wrapped]);
  }

  /** A Swift array of one element type, which may be empty. */
  array(element: bigint, values: readonly unknown[]): SwiftValue {
    return this.keep(
      this.collection(
        "Swift.Array",
        element,
        values.map((v) => this.placeAs(element, v)),
      ),
    );
  }

  /** A plain object as the C struct or enum it is of, or null for another type. */
  imported(name: string, value: unknown): SwiftValue | null {
    const type =
      name.startsWith("__C.") && isPlainObject(value)
        ? this.types.importedMetadata(name.slice("__C.".length))
        : null;
    return type !== null && this.cStructFields(type) ? this.keep(this.placeAs(type, value)) : null;
  }

  /** The fields a C struct has in TypeScript, and their types. */
  structFields(name: string): { readonly name: string; readonly type: string }[] | null {
    const metadata = this.types.importedMetadata(name.slice("__C.".length));
    const fields = metadata && this.cStructFields(metadata);
    return fields
      ? fields.map((f) => {
          const { module, name: type } = this.types.qualifiedName(f.metadata);
          return { name: f.name, type: `${module}.${type}` };
        })
      : null;
  }

  // ── Choosing an overload ──────────────────────────────────────

  private choose(
    title: string,
    overloads: readonly CatalogFunction[],
    args: readonly unknown[],
    call: Call,
  ): Bound {
    const fitting: Bound[] = [];
    const rejected: { readonly fn: CatalogFunction; readonly why: Why }[] = [];
    for (const fn of overloads) {
      const bound = this.bind(fn, args, call);
      if (typeof bound === "function") rejected.push({ fn, why: bound });
      else fitting.push(bound);
    }
    if (fitting.length === 1) return fitting[0]!;
    if (fitting.length === 0) {
      const reasons = rejected.map(({ fn, why }) => `  ${title}${describe(fn)}: ${why()}`);
      throw new TypeError(
        reasons.length === 1
          ? reasons[0]!.trim()
          : `no ${title} takes these arguments:\n${reasons.join("\n")}`,
      );
    }
    const compare = (a: Bound, b: Bound): number => {
      for (let i = 0; i < a.score.length; i++)
        if (a.score[i] !== b.score[i]) return a.score[i]! - b.score[i]!;
      return (
        this.nearer(b.fn, a.fn) - this.nearer(a.fn, b.fn) ||
        this.ownGenerics(a.fn) - this.ownGenerics(b.fn) ||
        Number(this.refines(b.fn, a.fn)) - Number(this.refines(a.fn, b.fn))
      );
    };
    const best = fitting.filter((a) => fitting.every((b) => a === b || compare(a, b) < 0));
    if (best.length === 1) return best[0]!;
    const tied = fitting.filter((a) => fitting.every((b) => a === b || compare(a, b) <= 0));
    throw new TypeError(
      `${title} is ambiguous between:\n${tied.map((b) => `  ${title}${describe(b.fn)}`).join("\n")}`,
    );
  }

  /** How many generic parameters a function has besides its type's. */
  private ownGenerics({ context, generics }: CatalogFunction): number {
    return generics.length === 1 && (this.isProtocol(context) || this.types.isGeneric(context))
      ? 0
      : (generics.at(-1) ?? 0);
  }

  /** 1 when `a` is declared closer to the value than `b`: by its type rather
   *  than a protocol, by a protocol that refines the other's, or as a
   *  requirement rather than what an extension gives types without their own. */
  private nearer(a: CatalogFunction, b: CatalogFunction): number {
    if (!this.isProtocol(b.context)) return 0;
    if (a.context === b.context) return Number(a.requirement === true && !b.requirement);
    return Number(
      !this.isProtocol(a.context) ||
        (this.catalog.refines[a.context]?.includes(b.context) ?? false),
    );
  }

  /** Whether everything `b` requires, `a` does too: `a` is then the more
   *  specialized overload, which Swift prefers. */
  private refines(a: CatalogFunction, b: CatalogFunction): boolean {
    const implies = (x: Requirement, y: Requirement): boolean =>
      keyOf(x.type) === keyOf(y.type) &&
      (x.k === "conforms" && y.k === "conforms"
        ? x.protocol === y.protocol ||
          (this.catalog.refines[x.protocol]?.includes(y.protocol) ?? false)
        : (x.k === "same" && y.k === "same") || (x.k === "superclass" && y.k === "superclass")
          ? keyOf(x.to) === keyOf(y.to)
          : x.k === "same" || x.k === y.k);
    return b.requirements.every((y) => a.requirements.some((x) => implies(x, y)));
  }

  /** Match arguments to parameters, or say why they do not fit. */
  private bind(fn: CatalogFunction, args: readonly unknown[], call: Call): Bound | Why {
    const { missing, labels, isVariadic } = this.factsOf(fn);
    if (missing) return missing;
    const { params } = fn;
    const given = new Map<number, unknown>();
    let positional = 0;
    let labelled = false;
    const score = { arity: 0, literal: 0, optional: 0, sync: 0 };

    let generics: Generics;
    if (call.self && !call.typeArgs) {
      const { unmet, bound } = this.receiver(fn, call.self);
      if (unmet) return unmet;
      generics = bound.copy();
    } else {
      generics = this.startGenerics(fn, call);
      const unmet = call.typeArgs ? this.unmetByContext(fn, generics) : null;
      if (unmet) return unmet;
    }
    const accept = (index: number, value: unknown): Why | null => {
      const why = this.mismatch(params[index]!.type, value, fn, generics, call);
      return (
        why &&
        (() =>
          `${params[index]!.label ? `'${params[index]!.label}'` : `argument ${index + 1}`} ${why()}`)
      );
    };
    const put = (index: number, written: unknown): Why | null => {
      const value =
        variadicElement(params[index]!.type) && !Array.isArray(written) ? [written] : written;
      const why = accept(index, value);
      if (why) return why;
      given.set(index, value);
      const type = params[index]!.type;
      // `(_: K.Type, _: K.Value)`: what the second can be, the first says.
      if (type.k === "metatype") this.infer(type, value, generics);
      if (optionalOf(type) && value !== null && !this.isOptionalValue(value)) score.optional++;
      const binding = optionalOf(type) ?? type;
      if (binding.k === "nominal" && binding.name === BINDING && isBinding(value)) {
        const held = heldValue(value);
        if (optionalOf(binding.args![0]!) && held !== null && !this.isOptionalValue(held))
          score.optional++;
      }
      const natural = LITERALS[typeof value];
      const wanted = optionalOf(type) ?? type;
      if (natural !== undefined && wanted.k === "nominal" && wanted.name !== natural)
        score.literal++;
      const f = functionType(type);
      if (f && typeof value === "function" && value.length !== f.params.length)
        score.arity += Math.abs(value.length - f.params.length);
      if (f && !f.async && value instanceof AsyncFunction) score.sync++;
      return null;
    };

    // The unlabelled `T...` that takes whatever comes next.
    let open: { readonly element: SwiftType; readonly values: unknown[] } | null = null;
    for (const [i, arg] of args.entries()) {
      if (open) {
        if (this.mismatch(open.element, arg, fn, generics, call) === null) {
          open.values.push(arg);
          continue;
        }
        open = null;
      }
      if (
        !labelled &&
        isPlainObject(arg) &&
        Object.keys(arg).length > 0 &&
        Object.keys(arg)
          .every((k) => labels.has(k))
      ) {
        labelled = true;
        for (const [label, value] of Object.entries(arg)) {
          if (value === undefined) continue;
          const why = put(labels.get(label)!, value);
          if (why) return why;
        }
        continue;
      }
      // The next unlabelled parameter, passing over optional ones it does not fit.
      let why: Why | null = null;
      let placed = false;
      while (positional < params.length && !placed) {
        const p = params[positional]!;
        if (p.label === "" && !given.has(positional)) {
          const element = variadicElement(p.type);
          const problem = put(positional, element ? [arg] : arg);
          if (problem === null) {
            placed = true;
            if (element) open = { element, values: given.get(positional) as unknown[] };
          } else {
            why ??= problem;
            if (!p.default) break;
          }
        } else if (
          p.label !== "" &&
          !p.default &&
          !given.has(positional) &&
          !labelled &&
          i < args.length - 1 &&
          !isPlainObject(args[i + 1])
        )
          break;
        positional++;
      }
      if (placed) continue;
      if (typeof arg === "function" && i === args.length - 1) {
        const index = trailingClosure(params, given);
        if (index !== null) {
          const problem = put(index, arg);
          if (problem) return problem;
          continue;
        }
      }
      if (why) return why;
      if (isPlainObject(arg)) {
        const unknown = Object.keys(arg)
          .find((k) => !labels.has(k));
        return () => (unknown ? `has no argument '${unknown}'` : "takes no such argument");
      }
      return () => `takes ${params.length === 0 ? "no arguments" : "no such unlabelled argument"}`;
    }

    for (const [i, p] of params.entries()) {
      if (given.has(i) || p.default) continue;
      if (variadicElement(p.type)) {
        given.set(i, []);
        continue;
      }
      const name = p.label ? `'${p.label}'` : `argument ${i + 1}`;
      return () =>
        p.noDefault
          ? `needs ${name}: its default cannot be used here (${p.noDefault})`
          : `needs ${name}`;
    }
    return {
      fn,
      given,
      score: [
        // Of functions that differ by `async`, the one that suits the closure,
        // then the one that need not be waited for (`SK_AsyncInSyncMismatch`
        // and `SK_SyncInAsync`, include/swift/Sema/Score.h).
        score.sync,
        fn.async ? 1 : 0,
        score.arity,
        fn.disfavored ? 1 : 0,
        score.literal,
        score.optional,
        fn.deprecated ? 1 : 0,
        // A variadic function is the less specialized: lib/Sema/CSRanking.cpp:867.
        params.length - given.size,
        isVariadic ? 1 : 0,
      ],
    };
  }

  /** What a function asks of the value it is called on, `extension View where
   *  Self: Equatable`, or of the types written out, that they are not. */
  private unmetByContext(fn: CatalogFunction, generics: Generics): Why | null {
    for (const r of fn.requirements) {
      const type = this.known(r.type, generics, fn);
      if (type === null) continue;
      if (r.k === "conforms") {
        if (
          this.types.descriptor(r.protocol) !== null &&
          this.types.witness(type, r.protocol) === 0n
        ) {
          return () => `needs ${this.types.name(type)} to conform to ${r.protocol}`;
        }
      } else if (r.k === "same") {
        if (this.known(r.to, generics, fn) === null) this.types.unify(r.to, type, generics);
        const to = this.known(r.to, generics, fn);
        if (to === null ? r.to.k === "nominal" && !this.types.isA(type, r.to.name) : to !== type) {
          return () =>
            `needs ${this.types.name(type)} to be ${to === null ? shortType(r.to) : this.types.name(to)}`;
        }
      } else if (r.k === "superclass") {
        if (r.to.k === "nominal" && !this.types.isA(type, r.to.name))
          return () => `needs ${this.types.name(type)} to be a ${shortType(r.to)}`;
        this.types.unify(r.to, type, generics);
      }
    }
    return null;
  }

  /** A type's metadata where every parameter in it is known. */
  private known(type: SwiftType, generics: Generics, fn: CatalogFunction): bigint | null {
    if (type.k === "member") {
      const base = this.known(type.base, generics, fn);
      if (base === null || (type.protocol && this.types.witness(base, type.protocol) === 0n))
        return null;
    }
    return this.types.metadata(type, generics, fn.requirements);
  }

  private isOptionalValue(value: unknown): boolean {
    const sv = this.swift(value);
    return sv !== null && this.types.isA(sv.metadata, OPTIONAL);
  }

  private receiver(fn: CatalogFunction, self: SwiftValue): Receiver {
    return entry(this.factsOf(fn).on, self.metadata, () => {
      const generics = this.genericsFrom(fn, { self });
      const bound = generics.copy();
      return { generics, bound, unmet: this.unmetByContext(fn, bound) };
    });
  }

  private startGenerics(fn: CatalogFunction, call: Omit<Call, "samples">): Generics {
    return call.self && !call.typeArgs
      ? this.receiver(fn, call.self)
          .generics.copy()
      : this.genericsFrom(fn, call);
  }

  private genericsFrom(fn: CatalogFunction, { self, typeArgs }: Omit<Call, "samples">): Generics {
    const generics = new Generics(fn.generics);
    if (typeArgs) {
      let at = 0;
      fn.generics.forEach((n, depth) => {
        for (let i = 0; i < n && at < typeArgs.length; i++, at++)
          if (typeArgs[at] !== null) generics.set(depth, i, typeArgs[at]!);
      });
    }
    if (!self || fn.generics.length === 0) return generics;
    if (this.isProtocol(fn.context)) generics.set(0, 0, self.metadata);
    else {
      const all = this.types.arguments(self.metadata, Infinity, fn.context);
      let at = 0;
      for (const [depth, level] of generics.params.entries())
        for (let i = 0; i < level.length && at < all.length; i++)
          generics.set(depth, i, all[at++]!);
    }
    return generics;
  }

  isProtocol(context: string): boolean {
    return this.catalog.descriptors[context]?.kind === "protocol";
  }

  /** Why a value cannot be passed as `type`, or null if it can. */
  private mismatch(
    type: SwiftType,
    value: unknown,
    fn: CatalogFunction,
    generics: Generics,
    call: Call,
  ): Why | null {
    const expected: Why = () => `should be ${shortType(type)}, not ${this.describeValue(value)}`;
    switch (type.k) {
      case "function":
        return this.closureMismatch(type, value, fn, generics, call);
      case "metatype":
        return this.namedType(value) === null
          ? () => `should be a type, not ${this.describeValue(value)}`
          : null;
      case "param": {
        const metadata = this.naturalType(value);
        if (metadata === null) return expected;
        return this.unmetRequirement(type, metadata, fn);
      }
      case "member": {
        if (value !== null && this.naturalType(value) !== null) return null;
        const known = this.known(type, generics, fn);
        if (value === null)
          return known === null || this.types.isA(known, OPTIONAL) ? null : expected;
        // A plain object is one of C's structs if the type is, and says nothing by itself.
        return known !== null &&
          isPlainObject(value) &&
          this.cStructFields(known) &&
          this.fields(known, value)
          ? null
          : expected;
      }
      case "existential": {
        const metadata = this.naturalType(value);
        if (metadata === null) return expected;
        if (type.superclass) {
          const why = this.mismatch(type.superclass, value, fn, generics, call);
          if (why) return why;
        }
        const missing = type.protocols.find(
          (p) => this.types.descriptor(p) !== null && this.types.witness(metadata, p) === 0n,
        );
        return missing
          ? () => `should conform to ${missing.slice(missing.indexOf(".") + 1)}`
          : null;
      }
      case "inout":
        return this.swift(value)
          ? this.mismatch(type.of, value, fn, generics, call)
          : isBinding(value)
            ? this.mismatch(type.of, value.value, fn, generics, call)
            : expected;
      case "tuple": {
        if (!Array.isArray(value) || value.length !== type.elements.length) return expected;
        const why = type.elements
          .map((e, i) => this.mismatch(e, value[i], fn, generics, call))
          .find((w) => w !== null);
        return why ? () => `has an element that ${why()}` : null;
      }
      case "nominal":
        break;
      default:
        return () => `is a ${type.k}, which cannot be passed yet`;
    }
    const inner = optionalOf(type);
    const sv = this.swift(value);
    if (sv && this.types.isA(sv.metadata, type.name)) {
      return this.argumentsFit(type, sv.metadata, generics, fn) ? null : expected;
    }
    if (inner) return value === null ? null : this.mismatch(inner, value, fn, generics, call);
    if (sv) return expected;
    const scalar = SCALARS[type.name];
    if (scalar) return scalar.accepts(value) ? null : expected;
    switch (type.name) {
      case "Swift.String":
      case STATIC_STRING:
        return typeof value === "string" ? null : expected;
      case CHARACTER:
        return typeof value === "string" && isCharacter(value) ? null : expected;
      case BINDING: {
        const why = isBinding(value)
          ? this.mismatch(type.args![0]!, heldValue(value), fn, generics, call)
          : null;
        return why ? () => `holds a value that ${why()}` : isBinding(value) ? null : expected;
      }
      case "Swift.Array":
      case "Swift.Set": {
        if (!Array.isArray(value)) return expected;
        for (const v of value) {
          const why = this.mismatch(type.args![0]!, v, fn, generics, call);
          if (why) return () => `has an element that ${why()}`;
        }
        return null;
      }
    }
    if (typeof value === "string" && this.stringLiteral(type.name)) {
      return this.stringLiteral(type.name) === "stringLiteral" || isCharacter(value)
        ? null
        : expected;
    }
    if (Array.isArray(value) && this.isOptionSet(type)) {
      const why = value
        .map((v) => this.mismatch(type, v, fn, generics, call))
        .find((w) => w !== null);
      return why ? () => `has a member that ${why()}` : null;
    }
    if (isFieldwise(type.name) && isPlainObject(value)) {
      const metadata = this.types.importsClass(type.name)
        ? 0n
        : this.types.metadata(type, generics, fn.requirements);
      return metadata === null || (metadata !== 0n && this.fields(metadata, value))
        ? null
        : expected;
    }
    return expected;
  }

  /** Whether the generic arguments of `metadata`, a `type` or a subclass, can
   *  be those of `type`, some of which may not be known. */
  private argumentsFit(
    type: SwiftType & { k: "nominal" },
    metadata: bigint,
    generics: Generics,
    fn: CatalogFunction,
  ): boolean {
    const actual = this.types.arguments(metadata, Infinity, type.name);
    return (type.args ?? []).every((a, i) => {
      const is = actual[i];
      if (is === undefined) return true;
      const known = this.known(a, generics, fn);
      if (known !== null) return known === is;
      if (a.k === "nominal")
        return this.types.isA(is, a.name) && this.argumentsFit(a, is, generics, fn);
      return a.k !== "param" || this.unmetRequirement(a, is, fn) === null;
    });
  }

  /** The initializer that makes a type from a string literal, or from one of a
   *  single character. Swift's own two are JavaScript's strings already. */
  private stringLiteral(name: string): keyof typeof STRING_LITERALS | null {
    if (name === "Swift.String" || name === CHARACTER) return null;
    return entry(this.literalInits, name, () => this.findStringLiteral(name));
  }

  private readonly literalInits = new Map<string, keyof typeof STRING_LITERALS | null>();

  private findStringLiteral(name: string): keyof typeof STRING_LITERALS | null {
    const init = this.catalog.functions[name]?.init ?? [];
    const labels = Object.keys(STRING_LITERALS) as (keyof typeof STRING_LITERALS)[];
    return (
      labels.find((label) =>
        init.some(
          ({ params: [p, ...rest] }) =>
            rest.length === 0 &&
            p?.label === label &&
            p.type.k === "nominal" &&
            p.type.name === STRING_LITERALS[label],
        ),
      ) ?? null
    );
  }

  private describeValue(value: unknown): string {
    const sv = this.swift(value);
    if (sv) return this.types.name(sv.metadata);
    if (value === null) return "null";
    if (typeof value === "string") return "a string";
    if (typeof value === "object")
      return Array.isArray(value) ? "an array" : `{ ${Object.keys(value).join(", ")} }`;
    return typeof value === "function"
      ? "a function"
      : `${typeof value} ${String(value as number | bigint | boolean | symbol | undefined)}`;
  }

  private unmetRequirement(type: SwiftType, metadata: bigint, fn: CatalogFunction): Why | null {
    const key = keyOf(type);
    for (const r of fn.requirements) {
      if (keyOf(r.type) !== key) continue;
      if (r.k === "superclass" && r.to.k === "nominal" && !this.types.isA(metadata, r.to.name)) {
        return () => `should be a ${shortType(r.to)}, which ${this.types.name(metadata)} is not`;
      }
      if (r.k !== "conforms" || this.types.descriptor(r.protocol) === null) continue;
      if (this.types.witness(metadata, r.protocol) === 0n) {
        return () =>
          `should conform to ${r.protocol.slice(r.protocol.indexOf(".") + 1)}, which ${this.types.name(metadata)} does not`;
      }
    }
    return null;
  }

  private closureMismatch(
    type: FunctionType,
    value: unknown,
    fn: CatalogFunction,
    generics: Generics,
    call: Call,
  ): Why | null {
    if (typeof value !== "function") {
      // An autoclosure is written as the value itself.
      return type.autoclosure
        ? this.mismatch(type.result, value, fn, generics, call)
        : () => `should be a function, not ${this.describeValue(value)}`;
    }
    if (this.carried(fn, generics) === keyOf(type.result)) return null;
    if (value.length > type.params.length)
      return () => `should take ${type.params.length} arguments, not ${value.length}`;
    // Running an async closure does something, so it is not asked for its type.
    if (type.async || isVoid(type.result) || type.params.length > 0) return null;
    const asked = this.asked(value as JSFunction, type, fn, call.samples);
    if (!asked) return null;
    const made = asked.value;
    const protocol = Array.isArray(made) ? this.builderFor(type, made as unknown[], fn) : null;
    const stranger =
      protocol === null
        ? undefined
        : this.parts(protocol, made as unknown[])
            .find((p) => this.types.witness(p.metadata, protocol) === 0n);
    if (stranger)
      return () =>
        `holds ${this.types.name(stranger.metadata)}, which is not a ${protocol!.slice(protocol!.indexOf(".") + 1)}`;
    const why = this.mismatch(type.result, made, fn, generics, call);
    return why && (() => `returns a value that ${why()}`);
  }

  /** The parameter a function only passes on, if it is not known already. */
  private carried(fn: CatalogFunction, generics: Generics): string | null {
    return fn.result.k !== "param" || generics.get(fn.result.depth, fn.result.index) !== undefined
      ? null
      : this.factsOf(fn).carried;
  }

  /** What a closure without arguments returns: its type decides generics. */
  private sample(
    body: JSFunction,
    type: FunctionType,
    fn: CatalogFunction,
    samples: Samples,
  ): unknown {
    if (!samples.has(body)) samples.set(body, attempt(body));
    const value = samples.get(body)!();
    if (!Array.isArray(value) && !isMissing(value)) return value;
    const protocol = this.builderFor(type, Array.isArray(value) ? value : [], fn);
    if (protocol === null) return value;
    if (!Array.isArray(value)) return this.block(protocol, []) ?? value;
    // The same list makes the same block however many overloads ask.
    let blocks = this.blocks.get(value);
    if (!blocks) this.blocks.set(value, (blocks = new Map()));
    let block = blocks.get(protocol);
    if (block === undefined) blocks.set(protocol, (block = this.block(protocol, value)));
    return block ?? value;
  }

  /** The same, or null if it threw and Swift is to see that when it calls it. */
  private asked(
    body: JSFunction,
    type: FunctionType,
    fn: CatalogFunction,
    samples: Samples,
  ): { readonly value: unknown } | null {
    try {
      return { value: this.sample(body, type, fn, samples) };
    } catch (e) {
      if (!type.throws) throw e;
      return null;
    }
  }

  private readonly blocks = new WeakMap<readonly unknown[], Map<string, SwiftValue | null>>();

  /** The protocol whose result builder makes what a closure returns. */
  private builderFor(
    { result, builder }: FunctionType,
    values: readonly unknown[],
    fn: CatalogFunction,
  ): string | null {
    if (result.k !== "param") return null;
    const key = keyOf(result);
    for (const r of fn.requirements) {
      if (
        r.k === "conforms" &&
        keyOf(r.type) === key &&
        this.catalog.blocks[r.protocol] !== undefined
      )
        return r.protocol;
    }
    const protocols = builder === undefined ? [] : (this.catalog.builders[builder] ?? []);
    return (
      protocols.find((p) =>
        this.parts(p, values)
          .every((v) => this.types.witness(v.metadata, p) !== 0n),
      ) ??
      protocols[0] ??
      null
    );
  }

  /** Several values as one, as the result builder that takes them would. */
  content(values: readonly unknown[]): SwiftValue {
    const all = values
      .filter((v) => !isMissing(v))
      .map((v) => this.value(v).metadata);
    const protocol = Object.keys(this.catalog.blocks)
      .find((p) => all.every((m) => this.types.witness(m, p) !== 0n));
    const block = protocol === undefined ? null : this.block(protocol, values);
    if (block === null)
      throw new TypeError(
        `no builder takes ${all.map((m) => this.types.name(m)).join(", ") || "nothing"}`,
      );
    return block;
  }

  /** A `Wrapped?` that holds a value, or nothing. */
  optional(wrapped: bigint, value: SwiftValue | null): SwiftValue {
    return this.keep(
      this.optionalPlace(wrapped, value === null ? null : () => this.borrowed(value)),
    );
  }

  /** What `if … else …` makes in a builder that takes both branches. */
  either(first: boolean, branches: readonly [SwiftValue, SwiftValue]): SwiftValue {
    const typeArgs = branches.map((b) => b.metadata);
    const label = first ? "first" : "second";
    for (const functions of Object.values(this.catalog.functions)) {
      for (const fn of functions.buildEither ?? []) {
        if (
          fn.internal ||
          fn.params[0]?.label !== label ||
          fn.generics.reduce((a, b) => a + b, 0) !== 2
        )
          continue;
        const call: Call = { samples: new Map(), typeArgs };
        const generics = this.startGenerics(fn, call);
        if (this.unmetByContext(fn, generics) === null)
          return now(this.invoke(fn, new Map([[0, branches[first ? 0 : 1]]]), call, generics))!;
      }
    }
    throw new TypeError(
      `no builder takes both ${typeArgs.map((m) => this.types.name(m)).join(" and ")}`,
    );
  }

  /** A builder's block: what several values in a row make in Swift. Nothing
   *  holds its place among views; other content has nothing to hold it with,
   *  and leaves it out. Null when there is nothing at all, and no type for it,
   *  or when the builder does not take one of the values. */
  private block(protocol: string, values: readonly unknown[]): SwiftValue | null {
    const parts = this.parts(protocol, values);
    if (parts.length === 0) return this.empty(protocol);
    if (parts.some((p) => this.types.witness(p.metadata, protocol) === 0n)) return null;
    if (parts.length === 1) return parts[0]!;
    const { k, type } = this.catalog.blocks[protocol]!;
    switch (k) {
      case "tuple":
        return this.callNow(type, "init", [this.tuple(parts)])!;
      case "builder":
        return this.callNow(
          type,
          "buildBlock",
          parts,
          undefined,
          this.builderArguments(type, parts),
        )!;
      // Its one field is the tuple, so it has the same layout.
      case "pack":
        return this.keep({
          ...this.borrowed(this.tuple(parts)),
          metadata: this.types.pack(
            type,
            parts.map((p) => p.metadata),
          ),
        });
    }
  }

  /** The arguments of a generic builder, `TableColumnBuilder<RowValue, Sort>`,
   *  from its parts, by what `buildBlock` of one says of it. Swift has them
   *  from the closure's attribute. Where parts differ, as columns that sort and
   *  columns that do not, `Never` is the one that says nothing. */
  private builderArguments(builder: string, parts: readonly SwiftValue[]): (bigint | null)[] {
    const one = this.catalog.functions[builder]!.buildBlock!.find(
      (f) => f.params.length === 1 && f.params[0]!.type.k === "param" && !f.disfavored,
    );
    if (!one || one.generics.length < 2) return [];
    const never = this.types.nominal("Swift.Never", []);
    const each = parts.map((part) => {
      const generics = new Generics(one.generics);
      this.types.unify(one.params[0]!.type, part.metadata, generics);
      for (const r of one.requirements) {
        if (r.k !== "same") continue;
        for (const [type, to] of [
          [r.type, r.to],
          [r.to, r.type],
        ] as const) {
          const known = this.known(to, generics, one);
          if (known !== null) this.types.unify(type, known, generics);
        }
      }
      return generics.params[0]!;
    });
    return each[0]!.map(
      (_, i) =>
        each
          .map((e) => e[i])
          .find((m) => m !== undefined && m !== never) ??
        each[0]![i] ??
        null,
    );
  }

  private empty(protocol: string): SwiftValue | null {
    const name = this.catalog.empties[protocol];
    return name === undefined ? null : this.callNow(name, "init", [])!;
  }

  private parts(protocol: string, values: readonly unknown[]): SwiftValue[] {
    return values.flatMap((v): SwiftValue[] => {
      if (isMissing(v)) return protocol === "SwiftUI.View" ? [this.empty(protocol)!] : [];
      const sv = this.swift(v);
      if (!sv) throw new TypeError(`a list of content holds ${this.describeValue(v)}`);
      return this.types.witness(sv.metadata, protocol) === 0n &&
        this.types.isA(sv.metadata, OPTIONAL) &&
        this.toJS(sv.ptr, sv.metadata) === null
        ? []
        : [sv];
    });
  }

  private tuple(values: readonly SwiftValue[]): SwiftValue {
    const metadata = this.types.tuple(values.map((v) => v.metadata));
    const { address, memory } = this.fresh(metadata);
    // (type, offset) pairs start at +24 (TargetTupleTypeMetadata).
    values.forEach((v, i) => {
      const offset = nativeWord(metadata + 32n + BigInt(i * 16)) & 0xffffffffn;
      this.moveTo(address + offset, this.borrowed(v));
    });
    return this.keep({ address, metadata, owned: true, memory });
  }

  private isOptionSet(type: SwiftType): boolean {
    const metadata = this.types.metadata(type, new Generics([]));
    return metadata !== null && this.types.isOptionSet(metadata);
  }

  /** The Swift type a value has when nothing says otherwise. */
  private naturalType(value: unknown): bigint | null {
    switch (typeof value) {
      case "string":
        return this.string;
      case "boolean":
        return this.types.nominal("Swift.Bool", []);
      case "number":
        return this.types.nominal("Swift.Double", []);
      case "bigint":
        return this.types.nominal("Swift.Int", []);
      default:
        break;
    }
    if (!Array.isArray(value)) return this.swift(value)?.metadata ?? null;
    // An array literal is an `Array` of what its elements all are.
    const element = value.length > 0 ? this.naturalType(value[0]) : null;
    return element !== null && value.every((v) => this.naturalType(v) === element)
      ? this.types.nominal("Swift.Array", [element])
      : null;
  }

  // ── Calling ───────────────────────────────────────────────────

  private invoke(
    fn: CatalogFunction,
    given: ReadonlyMap<number, unknown>,
    call: Call,
    generics = this.startGenerics(fn, call),
  ): Returned {
    const values = new Map(given);
    this.inferAll(fn, values, call, generics);
    this.checkGenerics(fn, generics, call.samples);
    const lent = call.above === undefined || fn.open?.method ? undefined : fn.open?.read;

    const args = new Arguments();
    const places: Place[] = [];
    const kept: unknown[] = [];
    const release = (): void => {
      for (const p of places)
        if (p.owned)
          VWT.of(p.metadata)
            .destroy(p.address, p.metadata);
      kept.length = 0;
    };
    let waits = false;
    try {
      const written: { target: { value: unknown }; place: Place }[] = [];
      const result = this.resultStorage(fn, generics);
      // A synchronous function has a register for the first, unless there are
      // several or some of the result comes back in registers (GenCall.cpp:711, 1116).
      const first = fn.async || result.isSplit ? undefined : result.indirect[0];
      // Four words that are the coroutine's while it lasts.
      const buffer = new BigUint64Array(4);
      if (lent) args.word(BigInt(ptr(buffer)));
      else
        for (const address of result.indirect.slice(first === undefined ? 0 : 1))
          args.word(address);
      // No actor: a task's own threads.
      if (fn.nonsending)
        args
          .word(0n)
          .word(0n);
      const pass = (type: SwiftType, value: unknown, consumed: boolean): void => {
        if (type.k === "tuple") {
          type.elements.forEach((e, i) => pass(e, (value as readonly unknown[])[i], consumed));
          return;
        }
        this.pass(
          args,
          type,
          (t) => {
            const place = this.place(t, value, generics, fn, call.samples);
            if (t.k !== "inout" || this.swift(value) || !isBinding(value)) return place;
            written.push({ target: value, place });
            return place;
          },
          generics,
          fn,
          consumed && type.k !== "inout",
          places,
          kept,
        );
      };
      for (const i of fn.passed ?? fn.params.keys())
        pass(fn.params[i]!.type, values.get(i), fn.params[i]!.consumed === true);
      const thrown = this.thrown(fn, result.layout, generics, fn);
      const error = thrown && this.fresh(thrown.metadata);
      kept.push(error);
      const self = this.passSelf(
        fn,
        args,
        generics,
        kept,
        call,
        thrown?.registers === null ? error!.address : null,
      );
      if (lent)
        return this.borrowLent(
          fn,
          { function: this.lookUp(lent, fn, call.above!), self },
          args,
          buffer,
          generics,
        );
      const target = {
        function: this.entryOf(fn, call),
        self: call.closure?.context ?? self,
        indirect: first,
      };
      const finish = (returned: CallResult): SwiftValue | undefined => {
        if (fn.throws && returned.error !== 0n) {
          result.abandon();
          throw this.errorNamed(
            `${fn.context}${describe(fn)} threw`,
            thrown ? this.errorFrom(thrown, error!, returned.banks) : returned.error,
          );
        }
        const value = result.take(returned.banks);
        for (const { target: to, place } of written)
          to.value = this.toJS(place.address, place.metadata);
        return value;
      };
      if (!fn.async) return finish(callSwiftInTask(target, args));
      waits = true;
      return callSwiftAsync(target, args, fn.throws ?? false).then((returned) => {
        try {
          return finish(returned);
        } finally {
          release();
        }
      });
    } finally {
      if (!waits) release();
    }
  }

  /** Evaluate omitted arguments' defaults into `values`, and learn every
   *  generic parameter: from the values passed, then from defaults, then from
   *  what closures return. */
  private inferAll(
    fn: CatalogFunction,
    values: Map<number, unknown>,
    call: Call,
    generics: Generics,
  ): void {
    const { equal } = this.factsOf(fn);
    const fixed = (): void => {
      for (let before = -1; before !== generics.open && generics.open > 0;) {
        before = generics.open;
        for (const [type, to] of equal) {
          if (this.known(type, generics, fn) !== null) continue;
          const metadata = this.known(to, generics, fn);
          if (metadata !== null) this.types.unify(type, metadata, generics);
        }
      }
    };
    fixed();
    fn.params.forEach((p, i) => {
      if (values.has(i)) this.infer(p.type, values.get(i), generics);
    });
    fixed();
    const carried = this.carried(fn, generics);
    if (carried !== null && fn.result.k === "param") {
      generics.set(fn.result.depth, fn.result.index, this.types.nominal("Swift.Int", []));
      generics.carried = { key: carried, outcomes: [] };
    }
    const asked = new Set<number>();
    const askClosures = (): void => {
      for (const [i, value] of values) {
        const f = functionType(fn.params[i]!.type);
        if (
          asked.has(i) ||
          !f ||
          f.async ||
          isVoid(f.result) ||
          keyOf(f.result) === carried ||
          f.params.length > 0 ||
          value === null
        )
          continue;
        asked.add(i);
        const made = this.swiftFunction(value);
        const result = made && this.types.functionResult(made.metadata);
        if (result !== null) this.types.unify(f.result, result, generics);
        else if (!made) {
          const given =
            typeof value === "function"
              ? this.asked(value as JSFunction, f, fn, call.samples)
              : { value };
          if (given) this.infer(f.result, given.value, generics);
        }
      }
      fixed();
    };
    const left = (): number[] => fn.params.flatMap((_, i) => (values.has(i) ? [] : [i]));
    // What a default gives can say what another's type is.
    const give = (which: readonly number[]): void => {
      for (const i of which) {
        const value = this.defaultValue(fn.params[i]!, generics);
        values.set(i, value);
        this.infer(fn.params[i]!.type, value, generics);
      }
      fixed();
    };
    const giveReady = (): void => {
      for (
        let ready;
        (ready = left().filter((i) => this.canGive(fn.params[i]!, generics))).length > 0;
      )
        give(ready);
    };
    giveReady();
    askClosures();
    giveReady();
    askClosures();
    for (const p of fn.params) {
      // A builder given a value can return a different type each time.
      const result = functionType(p.type)?.result;
      if (result?.k !== "param" || generics.get(result.depth, result.index) !== undefined) continue;
      if (
        fn.requirements.some(
          (r) =>
            r.k === "conforms" && r.protocol === "SwiftUI.View" && keyOf(r.type) === keyOf(result),
        )
      ) {
        generics.set(result.depth, result.index, this.types.nominal("SwiftUI.AnyView", []));
      }
    }
    // What TypeScript throws can be anything, so an error's type that nothing
    // else says is `any Error`, as Swift has it for a closure with a plain `throw`.
    for (const { thrown } of [
      fn,
      ...fn.params.map((p) => functionType(p.type) ?? ({} as { readonly thrown?: SwiftType })),
    ]) {
      if (thrown?.k === "param") generics.set(thrown.depth, thrown.index, this.types.anyError);
    }
    fixed();
    giveReady();
    give(left());
  }

  /** Learn generic parameters from a value given for `type`. */
  private infer(type: SwiftType, value: unknown, generics: Generics): void {
    if (type.k === "function") return;
    if (type.k === "metatype") {
      const named = this.namedType(value);
      if (named !== null)
        this.types.unify(
          type.of,
          typeof named === "string" ? this.types.nominal(named, []) : named,
          generics,
        );
      return;
    }
    if (type.k === "tuple") {
      if (Array.isArray(value)) type.elements.forEach((e, i) => this.infer(e, value[i], generics));
      return;
    }
    const natural = this.naturalType(value);
    if (type.k === "nominal" && !(natural !== null && this.types.isA(natural, type.name))) {
      const inner = type.args?.[0];
      if (type.name === OPTIONAL && value !== null) this.infer(inner!, value, generics);
      else if (type.name === BINDING && isBinding(value)) {
        this.infer(inner!, heldValue(value), generics);
        if (value.type !== undefined)
          this.infer({ k: "metatype", of: optionalOf(inner!) ?? inner! }, value.type, generics);
      } else if (Array.isArray(value) && inner)
        for (const v of value) this.infer(inner, v, generics);
      return;
    }
    if (natural !== null) this.types.unify(type, natural, generics);
  }

  /** Whether every type is known, and is what the function requires. */
  private checkGenerics(fn: CatalogFunction, generics: Generics, samples: Samples): void {
    const { fixed, members } = this.factsOf(fn);
    if (generics.open > 0)
      generics.params.forEach((level, depth) =>
        level.forEach((m, index) => {
          if (m !== undefined || fixed.has(`T${depth}_${index}`)) return;
          // If a closure threw instead of showing it, that is what went wrong.
          for (const outcome of samples.values()) outcome();
          throw new TypeError(
            `cannot tell what T${index} is in ${describe(fn)}; pass an argument that shows it`,
          );
        }),
      );
    for (const { type, to } of members) {
      const [is, asked] = [this.known(type, generics, fn), this.known(to, generics, fn)];
      if (is !== null && asked !== null && is !== asked) {
        throw new TypeError(
          `${describe(fn)} needs ${shortType(type)} to be ${this.types.name(asked)}, not ${this.types.name(is)}`,
        );
      }
    }
  }

  private table(
    fn: CatalogFunction,
    requirement: Requirement & { k: "conforms" },
    generics: Generics,
  ): bigint {
    return this.types.requireWitness(
      this.types.metadata(requirement.type, generics, fn.requirements)!,
      requirement.protocol,
    );
  }

  /** What an opaque type is made for: every parameter of its function that is
   *  not one type, then every witness table (`swift_getOpaqueTypeMetadata`). */
  private genericArguments(fn: CatalogFunction, generics: Generics): bigint[] {
    const { fixed } = this.factsOf(fn);
    return [
      ...generics.params.flatMap((level, depth) =>
        level.flatMap((m, index) => (fixed.has(`T${depth}_${index}`) ? [] : [m!])),
      ),
      ...fn.requirements.flatMap((r) =>
        r.k !== "conforms" || fixed.has(keyOf(r.type)) || this.types.descriptor(r.protocol) === null
          ? []
          : [this.table(fn, r, generics)],
      ),
    ];
  }

  /** Put one argument where Swift expects it. */
  private pass(
    args: Arguments,
    type: SwiftType,
    make: (type: SwiftType) => Place,
    generics: Generics,
    fn: CatalogFunction,
    consumes: boolean,
    places: Place[],
    kept: unknown[],
  ): void {
    if (type.k === "metatype") {
      // A type that is written out, other than a class, needs no telling.
      const of = this.types.metadata(type.of, generics, fn.requirements)!;
      if (type.of.k === "param" || type.of.k === "member" || type.of.k === "opaque" || isClass(of))
        args.word(of);
      return;
    }
    let place = make(type);
    if (consumes) place = this.givenAway(place);
    if (!consumes) places.push(place);
    else kept.push(place);
    if (this.byAddress(type)) {
      args.word(place.address);
      return;
    }
    const abi = valueAbi(this.rt, place.metadata);
    if (abi.registers) args.value(nativeBytes(place.address, abi.size), abi.registers);
    else args.word(place.address);
  }

  private byAddress(type: SwiftType): boolean {
    switch (type.k) {
      case "inout":
        return true;
      case "param":
      case "member":
      case "existential":
        return type.direct !== true;
      case "nominal":
        return type.byAddress === true;
      default:
        return false;
    }
  }

  /** Pass the value a function is called on, then the hidden arguments. What
   *  it returns goes in the register for `self`. */
  private passSelf(
    fn: CatalogFunction,
    args: Arguments,
    generics: Generics,
    kept: unknown[],
    { self, type }: Pick<Call, "self" | "type">,
    error: bigint | null,
  ): bigint | undefined {
    let context: bigint | undefined;
    if (fn.self === "metatype") {
      context = this.isProtocol(fn.context)
        ? generics.get(0, 0)!
        : (type ??
          this.types.nominal(
            fn.context,
            (fn.ofType ?? 0) === 0
              ? []
              : generics.params
                  .slice(0, fn.ofType)
                  .flat()
                  .map((m) => m!),
          ));
    } else if (fn.self) {
      if (!self) throw new TypeError(`${fn.context} member called without a value`);
      const place = fn.consuming ? this.givenAway(this.borrowed(self)) : this.borrowed(self);
      kept.push(place);
      if (fn.self === "reference") context = nativeWord(place.address);
      else {
        const abi = fn.self === "value" ? valueAbi(this.rt, self.metadata) : null;
        if (abi?.registers) args.value(nativeBytes(place.address, abi.size), abi.registers);
        else context = place.address;
      }
    }
    const hidden = fn.hidden ?? [];
    // Where to write the error goes last, but for the type and the conformance
    // that a requirement is given (`expandParameters`, lib/IRGen/GenCall.cpp:2099).
    const last = hidden.length - (fn.requirement ? 2 : 0);
    if (last === 0 && error !== null) args.word(error);
    for (const [i, h] of hidden.entries()) {
      if (h[0] === "self") args.word(self?.metadata ?? context!);
      else if (h[0] === "type") args.word(generics.get(h[1], h[2])!);
      else
        args.word(
          this.table(fn, fn.requirements[h[1]] as Requirement & { k: "conforms" }, generics),
        );
      if (i + 1 === last && error !== null) args.word(error);
    }
    return context;
  }

  private readonly layouts = new WeakMap<SwiftType, Map<bigint, ResultLayout>>();

  private resultLayout(type: SwiftType, metadata: bigint): ResultLayout {
    return entry(
      entry(this.layouts, type, () => new Map<bigint, ResultLayout>()),
      metadata,
      () => this.layOut(type, metadata),
    );
  }

  /** What a value is passed as: a tuple's elements each by itself. */
  private leaves(
    type: SwiftType,
    metadata: bigint,
    offset = 0,
  ): { readonly type: SwiftType; readonly metadata: bigint; readonly offset: number }[] {
    if (type.k !== "tuple") return [{ type, metadata, offset }];
    return tupleElements(metadata).flatMap((e, i) =>
      this.leaves(type.elements[i]!, e.metadata, offset + e.offset),
    );
  }

  private layOut(type: SwiftType, metadata: bigint): ResultLayout {
    const all = this.leaves(type, metadata);
    const isIndirect = (t: SwiftType): boolean => t.k === "opaque" || this.byAddress(t);
    const direct = all.filter((l) => !isIndirect(l.type));
    const joint =
      direct.length === 0
        ? null
        : direct.length === 1
          ? direct[0]!.metadata
          : this.types.tuple(direct.map((l) => l.metadata));
    const offsets =
      joint === null || direct.length === 1 ? [0] : tupleElements(joint).map((e) => e.offset);
    const vwt = joint === null ? null : VWT.of(joint);
    return {
      indirect: all.filter((l) => isIndirect(l.type)),
      registers: joint === null ? [] : valueAbi(this.rt, joint).registers,
      direct: vwt && { size: vwt.size, alignment: vwt.alignment, metadata: joint! },
      parts: direct.map((l, i) => ({ to: l.offset, from: offsets[i]!, metadata: l.metadata })),
    };
  }

  /** How a function or a closure throws, if it says what. In registers only if
   *  its result is too (`expandParameters`, lib/IRGen/GenCall.cpp:2108), and only
   *  whole numbers and pointers (`combineResultAndTypedErrorType`, :432). */
  private thrown(
    { thrown }: { readonly thrown?: SwiftType },
    result: ResultLayout | null,
    generics: Generics,
    fn: CatalogFunction,
  ): Thrown | null {
    if (!thrown) return null;
    const metadata = this.types.metadata(thrown, generics, fn.requirements);
    if (metadata === null)
      throw new TypeError(`cannot tell what ${shortType(thrown)} is in ${describe(fn)}`);
    const registers =
      this.byAddress(thrown) ||
      (result && (result.registers === null || result.indirect.length > 0))
        ? null
        : valueAbi(this.rt, metadata).registers;
    return { metadata, registers: registers?.some((r) => r.isFloat) ? null : registers };
  }

  /** What to throw for an `any Error`, +1. */
  private errorNamed(message: string, error: bigint): SwiftError {
    const { anyError } = this.types;
    const held = SwiftValue.initialized(anyError, this.rt, (to) => {
      nativeWords(to, 1)[0] = error;
    });
    return new SwiftError(message, held, () => this.toJS(held.ptr, anyError));
  }

  /** The `any Error`, +1, of one that a function threw. */
  private errorFrom(
    { metadata, registers }: Thrown,
    { address, memory }: { address: bigint; memory: Uint8Array },
    banks: Uint8Array,
  ): bigint {
    if (registers) storeRegisters(banks, registers, memory);
    return this.boxed(address, metadata, true);
  }

  private boxed(address: bigint, metadata: bigint, take: boolean): bigint {
    const box = new BigUint64Array(1);
    this.types.cast(BigInt(ptr(box)), this.types.anyError, address, metadata, take);
    return box[0]!;
  }

  /** Give Swift what a closure threw. `to` is where Swift wants an error that
   *  does not go in registers. */
  private giveError(
    call: ArgumentReader,
    thrown: Thrown | null,
    to: bigint | null,
    error: unknown,
  ): void {
    const sv = this.swift(error);
    const any =
      sv && this.types.witness(sv.metadata, "Swift.Error") !== 0n
        ? this.boxed(sv.ptr, sv.metadata, false)
        : swiftErrorOf(error);
    if (!thrown) {
      call.throw(any);
      return;
    }
    const { memory } = this.fresh(thrown.metadata);
    const box = new BigUint64Array([any]);
    // One of another type it cannot throw, as if it did not throw at all.
    if (
      !this.types.tryCast(
        to ?? BigInt(ptr(memory)),
        thrown.metadata,
        BigInt(ptr(box)),
        this.types.anyError,
      )
    )
      throw error;
    if (thrown.registers) call.returnValue(memory, thrown.registers);
    keepAlive(box);
    call.throw(1n);
  }

  /** Where a function puts its result, and how to take it from there. */
  private resultStorage(
    fn: CatalogFunction,
    generics: Generics,
  ): {
    readonly layout: ResultLayout | null;
    readonly indirect: readonly bigint[];
    readonly isSplit: boolean;
    take(banks: Uint8Array): SwiftValue | undefined;
    abandon(): void;
  } {
    if (isVoid(fn.result))
      return {
        layout: null,
        indirect: [],
        isSplit: false,
        take: () => undefined,
        abandon: () => {},
      };
    const metadata =
      fn.result.k === "opaque"
        ? this.opaqueResult(fn, generics)
        : this.types.metadata(fn.result, generics, fn.requirements)!;
    const vwt = VWT.of(metadata);
    const layout = this.resultLayout(fn.result, metadata);
    const out = this.rt.alloc(Math.max(vwt.stride, 1), vwt.alignment);
    const { direct, registers } = layout;
    const joint = direct && new Uint8Array(new ArrayBuffer(Math.max(direct.size, 16)));
    const at = joint && BigInt(ptr(joint));
    return {
      layout,
      indirect: [
        ...(registers === null ? [at!] : []),
        ...layout.indirect.map((l) => out + BigInt(l.offset)),
      ],
      isSplit: isSplit(layout),
      take: (banks) => {
        if (joint) {
          if (registers) storeRegisters(banks, registers, joint);
          for (const p of layout.parts)
            VWT.of(p.metadata)
              .initializeWithTake(out + BigInt(p.to), at! + BigInt(p.from), p.metadata);
        }
        const result = this.managed(out, metadata);
        return generics.carried
          ? (generics.carried.outcomes[Number(this.toJS(result.ptr, metadata))]!() as
              SwiftValue | undefined)
          : result;
      },
      abandon: () => this.rt.dealloc(out),
    };
  }

  private managed(address: bigint, metadata: bigint): SwiftValue {
    return new SwiftValue(address, metadata, this.rt);
  }

  /** The concrete type behind `some P` (`swift_getOpaqueTypeMetadata`,
   *  stdlib/public/runtime/MetadataLookup.cpp). */
  private opaqueResult(fn: CatalogFunction, generics: Generics): bigint {
    // The witness tables passed with them follow from the parameters.
    return entry(this.factsOf(fn).opaque, generics.all, () => {
      const descriptor = this.address(fn, fn.descriptor ?? `${fn.symbol}QOMQ`);
      const all = this.genericArguments(fn, generics);
      const args = new BigUint64Array(all.length > 0 ? all : [0n]);
      return this.types.core.swift_getOpaqueTypeMetadata(
        0n,
        BigInt(ptr(args)),
        descriptor,
        0,
      ) as bigint;
    });
  }

  // ── Values ────────────────────────────────────────────────────

  private fresh(metadata: bigint): { address: bigint; memory: Uint8Array; vwt: VWT } {
    const vwt = VWT.of(metadata);
    // Over an explicit buffer: asking a small array for `.buffer` later would
    // move its bytes, and leave this address behind.
    const memory = new Uint8Array(new ArrayBuffer(Math.max(vwt.stride, 16)));
    return { address: BigInt(ptr(memory)), memory, vwt };
  }

  private copy(place: Place): Place {
    const { address, memory, vwt } = this.fresh(place.metadata);
    vwt.initializeWithCopy(address, place.address, place.metadata);
    return { address, metadata: place.metadata, owned: true, memory };
  }

  /** A value for a function that takes ownership: ours, or a copy. One that
   *  cannot be copied is gone afterwards, as in Swift. */
  private givenAway(place: Place): Place {
    if (place.owned) return place;
    if (VWT.of(place.metadata).isCopyable || !(place.memory instanceof SwiftValue))
      return this.copy(place);
    const { address, memory } = this.fresh(place.metadata);
    place.memory.moveTo(address);
    return { address, metadata: place.metadata, owned: true, memory };
  }

  private borrowed(value: SwiftValue): Place {
    return { address: value.ptr, metadata: value.metadata, owned: false, memory: value };
  }

  /** Move a place's value to `address`, copying it if it is not ours. */
  private moveTo(address: bigint, place: Place): void {
    const vwt = VWT.of(place.metadata);
    if (place.owned) vwt.initializeWithTake(address, place.address, place.metadata);
    else vwt.initializeWithCopy(address, place.address, place.metadata);
  }

  private scalar(scalar: Scalar, metadata: bigint, value: unknown): Place {
    const { address, memory } = this.fresh(metadata);
    scalar.write(new DataView(memory.buffer), value as never);
    return { address, metadata, owned: true, memory };
  }

  /** A value of a type known only by its metadata. */
  private placeAs(metadata: bigint, value: unknown): Place {
    const sv = this.swift(value);
    if (sv) {
      if (
        sv.metadata === metadata ||
        (isClass(sv.metadata) && isClass(metadata) && inheritsFrom(sv.metadata, metadata))
      )
        return this.borrowed(sv);
      if (metadata === this.types.nominal("SwiftUI.AnyView", [])) {
        const erased = this.callNow("SwiftUI.AnyView", "init", [sv])!;
        return this.borrowed(erased);
      }
      throw new TypeError(
        `expected ${this.types.name(metadata)}, not ${this.types.name(sv.metadata)}`,
      );
    }
    const scalar = this.scalars.get(metadata);
    if (scalar?.accepts(value)) return this.scalar(scalar, metadata, value);
    if (
      typeof value === "string" &&
      (metadata === this.string || (metadata === this.character && isCharacter(value)))
    ) {
      const memory = createSwiftString(value);
      return { address: BigInt(ptr(memory)), metadata, owned: true, memory };
    }
    if (typeof value === "string" && metadata === this.types.nominal(STATIC_STRING, []))
      return this.staticString(metadata, value);
    if (this.types.isA(metadata, OPTIONAL)) {
      const payload = this.types.arguments(metadata, 1)[0]!;
      return this.optionalPlace(
        payload,
        value === null ? null : () => this.placeAs(payload, value),
      );
    }
    if (Array.isArray(value) && this.types.isTuple(metadata)) {
      const { address, memory } = this.fresh(metadata);
      tupleElements(metadata).forEach((e, i) =>
        this.moveTo(address + BigInt(e.offset), this.placeAs(e.metadata, value[i])),
      );
      return { address, metadata, owned: true, memory };
    }
    if (Array.isArray(value)) {
      const name = ["Swift.Array", SET].find((n) => this.types.isA(metadata, n));
      if (name !== undefined) {
        const element = this.types.arguments(metadata, 1)[0]!;
        return this.collection(
          name,
          element,
          value.map((v) => this.placeAs(element, v)),
        );
      }
    }
    if (isPlainObject(value) && this.cStructFields(metadata)) {
      const fields = this.fields(metadata, value);
      if (fields) return this.fieldwise(metadata, fields);
    }
    throw new TypeError(`expected ${this.types.name(metadata)}, not ${this.describeValue(value)}`);
  }

  /** Address, length in bytes, and flags: 2 where all of it is ASCII. The
   *  struct is frozen (stdlib/public/core/StaticString.swift). */
  private staticString(metadata: bigint, value: string): Place {
    let text = literals.get(value);
    if (!text) literals.set(value, (text = new TextEncoder().encode(`${value}\0`)));
    const words = new BigUint64Array([
      BigInt(ptr(text)),
      BigInt(text.length - 1),
      text.every((b) => b < 0x80) ? 2n : 0n,
    ]);
    const memory = new Uint8Array(words.buffer);
    return { address: BigInt(ptr(memory)), metadata, owned: false, memory };
  }

  private place(
    type: SwiftType,
    value: unknown,
    generics: Generics,
    fn: CatalogFunction,
    samples: Samples,
  ): Place {
    if (type.k === "function") return this.closure(type, value, generics, fn, samples);
    if (type.k === "existential") return this.existential(type, value, generics, fn);
    if (type.k === "inout")
      return this.place(
        type.of,
        !this.swift(value) && isBinding(value) ? value.value : value,
        generics,
        fn,
        samples,
      );
    const metadata =
      type.k === "nominal" && optionalOf(type)?.k === "function"
        ? 0n
        : this.types.metadata(type, generics, fn.requirements);
    if (metadata === null) throw new TypeError(`cannot tell what ${shortType(type)} is`);
    const sv = this.swift(value);
    if (
      type.k !== "nominal" ||
      (sv &&
        (sv.metadata === metadata ||
          (isClass(sv.metadata) && this.types.isA(sv.metadata, type.name))))
    ) {
      return sv && type.k === "nominal" ? this.borrowed(sv) : this.placeAs(metadata, value);
    }
    const inner = optionalOf(type);
    const already = inner?.k === "function" ? this.swiftFunction(value) : null;
    if (already && this.types.isA(already.metadata, OPTIONAL)) return this.borrowed(already);
    if (inner)
      return this.optionalArgument(
        inner,
        value === null ? null : (t) => this.place(t, value, generics, fn, samples),
        generics,
        fn,
      );
    const literal = typeof value === "string" ? this.stringLiteral(type.name) : null;
    if (literal) return this.borrowed(this.callNow(type.name, "init", [{ [literal]: value }])!);
    if (type.name === BINDING && isBinding(value))
      return this.binding(value, this.types.metadata(type.args![0]!, generics, fn.requirements)!);
    if (Array.isArray(value)) {
      const elements = (element: SwiftType): Place[] =>
        value.map((v) => this.place(element, v, generics, fn, samples));
      return type.args?.length
        ? this.collection(type.name, this.types.arguments(metadata, 1)[0]!, elements(type.args[0]!))
        : this.optionSet(metadata, elements(type));
    }
    const fields =
      isFieldwise(type.name) && isPlainObject(value) ? this.fields(metadata, value) : null;
    if (fields) return this.fieldwise(metadata, fields);
    return this.placeAs(metadata, value);
  }

  private optionalArgument(
    inner: SwiftType,
    make: ((type: SwiftType) => Place) | null,
    generics: Generics,
    fn: CatalogFunction,
  ): Place {
    const payload =
      inner.k === "function"
        ? this.types.functionMetadata()
        : this.types.metadata(inner, generics, fn.requirements);
    if (payload === null) throw new TypeError(`cannot tell what ${shortType(inner)} is`);
    return this.optionalPlace(payload, make && (() => make(inner)));
  }

  private optionalPlace(payload: bigint, make: (() => Place) | null): Place {
    const metadata = this.types.nominal(OPTIONAL, [payload]);
    const { address, memory } = this.fresh(metadata);
    if (make) this.moveTo(address, make());
    VWT.of(payload)
      .storeEnumTagSinglePayload(address, make ? 0 : 1, 1, payload);
    return { address, metadata, owned: true, memory };
  }

  private binding(target: { value: unknown }, metadata: bigint): Place {
    if (target instanceof HeldBinding) {
      const type = this.types.nominal(BINDING, [metadata]);
      const { address, memory } = this.fresh(type);
      const first = this.placeAs(metadata, target.held);
      target.project(
        {
          initialize: (at) => this.write(at, metadata, target.held),
          assign: (at) =>
            scopedPins(() => {
              target.value = this.toJS(at, metadata);
            }),
        },
        first.address,
        metadata,
        address,
      );
      if (first.owned)
        VWT.of(metadata)
          .destroy(first.address, metadata);
      return { address, metadata: type, owned: true, memory };
    }
    const init = this.catalog.functions[BINDING]?.init?.find(
      (f) =>
        f.params
          .map((p) => p.label)
          .join() === "get,set" && functionType(f.params[1]!.type)!.params.length === 1,
    );
    if (!init) throw new Error("no Binding.init(get:set:)");
    const generics = new Generics(init.generics);
    generics.set(0, 0, metadata);
    const given = new Map<number, unknown>([
      [0, () => target.value],
      [
        1,
        (v: unknown) => {
          target.value = v;
        },
      ],
    ]);
    const samples: Samples = new Map([[given.get(0), () => target.value]]);
    return this.borrowed(now(this.invoke(init, given, { samples }, generics))!);
  }

  private optionSet(metadata: bigint, members: readonly Place[]): Place {
    const { address, memory, vwt } = this.fresh(metadata);
    for (const m of members)
      nativeBytes(m.address, vwt.size).forEach((b, i) => {
        memory[i]! |= b;
      });
    return { address, metadata, owned: true, memory };
  }

  private collection(name: string, element: bigint, elements: readonly Place[]): Place {
    const vwt = VWT.of(element);
    const together = this.rt.alloc(Math.max(elements.length * vwt.stride, 1), vwt.alignment);
    elements.forEach((e, i) => this.moveTo(together + BigInt(i * vwt.stride), e));
    const list = createSwiftArray(element, together, elements.length);
    this.rt.dealloc(together);
    const arrayType = this.types.nominal("Swift.Array", [element]);
    const place: Place = {
      address: BigInt(ptr(list)),
      metadata: arrayType,
      owned: true,
      memory: list,
    };
    if (name === "Swift.Array") return place;
    return this.borrowed(this.callNow(name, "init", [this.keep(place)], undefined, [element])!);
  }

  /** `{ width, height }` for a struct: its fields, or null when the names are
   *  not the struct's. */
  private fields(
    metadata: bigint,
    value: Readonly<Record<string, unknown>>,
  ): { offset: number; metadata: bigint; value: unknown }[] | null {
    const own = this.cStructFields(metadata);
    if (own)
      return Object.keys(value).length === own.length && own.every((f) => f.name in value)
        ? own.map((f) => ({ ...f, value: value[f.name] }))
        : null;
    const names = readFieldDescriptor(metadata)?.records.map((r) => r.name);
    const members = structMembers(this.rt, metadata);
    if (
      !names ||
      !members?.complete ||
      names.length !== Object.keys(value).length ||
      !names.every((n) => n !== null && n in value)
    )
      return null;
    return members.members.map((m, i) => ({ ...m, value: value[names[i]!] }));
  }

  private fieldwise(
    metadata: bigint,
    fields: readonly { offset: number; metadata: bigint; value: unknown }[],
  ): Place {
    const { address, memory } = this.fresh(metadata);
    for (const f of fields)
      this.moveTo(address + BigInt(f.offset), this.placeAs(f.metadata, f.value));
    return { address, metadata, owned: true, memory };
  }

  private existential(
    type: SwiftType & { k: "existential" },
    value: unknown,
    generics: Generics,
    fn: CatalogFunction,
  ): Place {
    const natural = this.naturalType(value);
    if (natural === null)
      throw new TypeError(`expected ${shortType(type)}, not ${this.describeValue(value)}`);
    const inner = this.placeAs(natural, value);
    const metadata = this.types.metadata(type, generics, fn.requirements);
    if (metadata === null) throw new TypeError(`cannot tell what ${shortType(type)} is`);
    const { address, memory } = this.fresh(metadata);
    this.types.cast(address, metadata, inner.address, natural, inner.owned);
    return { address, metadata, owned: true, memory: [memory, inner] };
  }

  // ── Closures ──────────────────────────────────────────────────

  /** A function that is Swift's own already, as a default can be, or an
   *  optional one. */
  private swiftFunction(value: unknown): SwiftValue | null {
    if (!(value instanceof SwiftValue)) return null;
    const type = this.types.isA(value.metadata, OPTIONAL)
      ? this.types.arguments(value.metadata, 1)[0]!
      : value.metadata;
    return this.types.functionResult(type) !== null ? value : null;
  }

  private closure(
    type: FunctionType,
    value: unknown,
    generics: Generics,
    fn: CatalogFunction,
    samples: Samples,
  ): Place {
    const already = this.swiftFunction(value);
    if (already) return this.borrowed(already);
    const body: JSFunction = typeof value === "function" ? (value as JSFunction) : () => value;
    const memory = new BigUint64Array(2);
    const metadata = this.types.functionMetadata();
    const place: Place = { address: BigInt(ptr(memory)), metadata, owned: true, memory };
    const scalars = type.params.map((p) => (p.k === "nominal" ? p.name : ""));
    if (
      isVoid(type.result) &&
      !type.async &&
      !type.throws &&
      scalars.every((n) => isSupportedClosureArgType(n))
    ) {
      const action = createAction(scalars, (...args: unknown[]) => {
        scopedPins(() => body(...args));
      });
      memory.set([action.func, action.context]);
      return place;
    }
    const { carried } = generics;
    const holds = carried?.key === keyOf(type.result) ? carried.outcomes : null;
    const answer = this.answer(type, generics, fn);
    if (type.async) {
      const native = createAsyncClosure((call) =>
        this.answerLater(call, answer, (args) => {
          const running = body(...args);
          if (!holds) return running;
          return (
            Promise.resolve(running)
              .then(
                (returned) => holds.push(() => returned) - 1,
                (e: unknown) =>
                  holds.push(() => {
                    throw e;
                  }) - 1,
              )
          );
        }),
      );
      memory.set([native.functionPointer, native.context]);
      return place;
    }
    // A closure that cannot escape runs now, so what it was sampled as stands.
    let sampled =
      !holds && !type.escaping && samples.has(value)
        ? attempt(() => this.sample(body, type, fn, samples))
        : null;
    const native = createSwiftClosure(
      this.rt,
      (call) =>
        this.answerNow(call, answer, (args) => {
          const first = sampled;
          sampled = null;
          return holds
            ? holds.push(attempt(() => body(...args))) - 1
            : first
              ? first()
              : this.sample(() => body(...args), type, fn, new Map());
        }),
      answer.size,
    );
    memory.set([native.functionPointer, native.context]);
    return place;
  }

  /** How Swift calls a function of this type that is TypeScript's. */
  private answer(type: Answering, generics: Generics, fn: CatalogFunction): Answer {
    const params = type.params.map((p, i) =>
      this.received(p, type.consumes?.includes(i) === true, generics, fn),
    );
    const result = isVoid(type.result)
      ? null
      : this.types.metadata(type.result, generics, fn.requirements);
    if (result === null && !isVoid(type.result))
      throw new TypeError(
        `cannot tell what a function returning ${shortType(type.result)} returns`,
      );
    const layout = result === null ? null : this.resultLayout(type.result, result);
    const sizes =
      layout === null
        ? []
        : [
            ...(layout.registers === null ? [layout.direct!.size] : []),
            ...layout.indirect.map((l) => VWT.of(l.metadata).size),
          ];
    const inRegister = !type.async && sizes.length > 0 && !isSplit(layout!);
    const thrown = this.thrown(type, layout, generics, fn);
    return {
      layout,
      size: inRegister ? sizes[0]! : 0,
      places: (call) => {
        const to = sizes.map((_, i) => (i === 0 && inRegister ? call.indirect : call.word()));
        // The actor, which is for Swift code.
        if (type.nonsending) call.skip([8, 8]);
        return to;
      },
      receive: (call, references) => params.map((p) => p(call, references, type.async === true)),
      errorAt: (call) => {
        for (let i = 0; i < (type.hidden ?? 0); i++) call.word();
        return thrown?.registers === null ? call.word() : null;
      },
      give: (call, to, returned) => {
        if (layout)
          this.giveResult(
            call,
            layout,
            to,
            this.place(type.result, returned, generics, fn, new Map()),
          );
      },
      fail: (call, to, error, errorTo) => {
        try {
          if (!type.throws) throw error;
          this.giveError(call, thrown, errorTo, error);
        } catch (e) {
          to.forEach((address, i) => nativeBytes(address, sizes[i]!).fill(0));
          throw e;
        }
      },
    };
  }

  /** Run `body` for a call that waits for it. */
  private answerNow(
    call: ArgumentReader,
    answer: Answer,
    body: (args: unknown[]) => unknown,
  ): void {
    scopedPins(() => {
      const to = answer.places(call);
      const references: Reference[] = [];
      let errorTo: bigint | null = null;
      try {
        const args = answer.receive(call, references);
        errorTo = answer.errorAt(call);
        answer.give(call, to, body(args));
      } catch (e) {
        answer.fail(call, to, e, errorTo);
      } finally {
        for (const r of references) r.end();
      }
    });
  }

  /** The same for an async one. */
  private async answerLater(
    call: ArgumentReader,
    answer: Answer,
    body: (args: unknown[]) => unknown,
  ): Promise<void> {
    const to = answer.places(call);
    const references: Reference[] = [];
    let errorTo: bigint | null = null;
    try {
      const returned = await scopedPins(() => {
        const args = answer.receive(call, references);
        errorTo = answer.errorAt(call);
        return body(args);
      });
      scopedPins(() => answer.give(call, to, returned));
    } catch (e) {
      answer.fail(call, to, e, errorTo);
    } finally {
      for (const r of references) r.end();
    }
  }

  // ── Methods ───────────────────────────────────────────────────

  /** The functions of this name that a class has from the classes it inherits
   *  from, and not from protocols. */
  inherited(cls: bigint, name: string, isStatic: boolean): readonly CatalogFunction[] {
    if (name === "init") return [];
    return (
      this.declaring(name)
        .filter((c) => !this.isProtocol(c) && this.types.isA(cls, c))
        .flatMap((c) =>
          this.catalog.functions[c]![name]!.filter(
            (f) => (f.isStatic === true) === isStatic && !f.internal,
          ),
        )
    );
  }

  isClass(context: string): boolean {
    return this.catalog.descriptors[context]?.kind === "class";
  }

  /** Whether a class can be extended outside of its library. */
  isOpen(context: string): boolean {
    return this.catalog.open[context] !== undefined;
  }

  /** The functions of this name that a class which extends `cls` can override,
   *  or why there are none. */
  overridable(cls: bigint, name: string, isStatic: boolean): readonly CatalogFunction[] | string {
    const found = this.inherited(cls, name, isStatic);
    const classes = Object.entries(this.catalog.open)
      .filter(([c]) => this.types.isAvailable(c) && this.types.isA(cls, c));
    const closed = classes.find(([, { closed: names }]) => Object.hasOwn(names, name));
    const isFinal = (f: CatalogFunction): string | undefined =>
      classes.find(([, { final }]) =>
        [f.open?.method, f.open?.read].some((p) => p && final.includes(p.symbol)),
      )?.[0];
    const open = found.filter((f) => f.open && isFinal(f) === undefined);
    if (open.length > 0) return open;
    if (closed && !found.some((f) => f.open))
      return `'${name}' of ${closed[0]} cannot be overridden: ${closed[1].closed[name]!}`;
    return found.length === 0
      ? []
      : `'${name}' of ${found[0]!.open ? isFinal(found[0]!)! : found[0]!.context} is not open`;
  }

  /** What a class that extends `cls` has to point to for `body` to be what it
   *  does for `fn`: called, or asked to lend its result. */
  implement(fn: CatalogFunction, cls: bigint, body: MethodBody): Implementation[] {
    const { method, read } = fn.open!;
    return [
      ...(method
        ? [{ slot: this.slot(fn, method, cls), code: this.methodCode(fn, method, cls, body) }]
        : []),
      ...(read
        ? [{ slot: this.slot(fn, read, cls), code: this.lendingCode(fn, read, cls, body, null) }]
        : []),
    ];
  }

  /** The same for a setter's `_modify`, which gets the value, lends it, and
   *  sets it once it has been changed. */
  implementModify(
    setter: CatalogFunction,
    cls: bigint,
    get: MethodBody,
    set: MethodBody,
  ): Implementation[] {
    const { modify } = setter.open!;
    return modify
      ? [
          {
            slot: this.slot(setter, modify, cls),
            code: this.lendingCode(setter, modify, cls, get, set),
          },
        ]
      : [];
  }

  /** Where in a class the code of a method is: which word the runtime reads
   *  from one whose words are their own numbers. */
  private slot(fn: CatalogFunction, place: OverridePlace, cls: bigint): number {
    // `TargetClassMetadata` (include/swift/ABI/Metadata.h): how many bytes the
    // class has, and how many of them are before its address.
    const [size, before] = new Uint32Array(nativeBytes(cls + 56n, 8).slice().buffer);
    const words = BigUint64Array.from({ length: (size! - before!) / 8 }, (_, i) => BigInt(i));
    const slot = Number(this.lookUp(place, fn, BigInt(ptr(words))));
    keepAlive(words);
    return slot;
  }

  private methodCode(
    fn: CatalogFunction,
    place: OverridePlace,
    cls: bigint,
    body: MethodBody,
  ): bigint {
    const order = [...(fn.passed ?? fn.params.keys())];
    const answerTo = this.answers(fn, place, cls, {
      params: order.map((i) => fn.params[i]!.type),
      consumes: order.flatMap((i, n) => (fn.params[i]!.consumed ? [n] : [])),
      result: fn.result,
      ...(fn.throws ? { throws: true } : {}),
      ...(fn.thrown ? { thrown: fn.thrown } : {}),
      ...(fn.async ? { async: true } : {}),
      ...(fn.nonsending ? { nonsending: true } : {}),
    });
    const run =
      (self: bigint) =>
      (args: unknown[]): unknown =>
        body(
          self,
          this.written(
            fn,
            fn.params.map((_, i) => args[order.indexOf(i)]),
          ),
        );
    // It would have to copy those on its caller's stack before it waits.
    if (fn.async && !fitRegisters([...place.before!, ...(fn.hidden ?? []).map(() => 8 as const)])) {
      throw new TypeError(
        `${fn.context}${describe(fn)} cannot be overridden: it is async, and takes more than there are registers for`,
      );
    }
    if (fn.async)
      return createAsyncMethod((call) =>
        this.answerLater(call, answerTo(call).answer, run(call.self)),
      );
    let size = 0;
    try {
      size = answerTo(null).answer.size;
    } catch (e) {
      // It depends on types that only a call says.
      if (!(e instanceof TypeError)) throw e;
    }
    return createMethod(
      (call) => this.answerNow(call, answerTo(call).answer, run(call.self)),
      size,
    );
  }

  /** How Swift calls a method, by the types of the call: `null` asks what can
   *  be said without one. */
  private answers(
    fn: CatalogFunction,
    { before = [] }: OverridePlace,
    cls: bigint,
    type: Answering,
  ): (call: ArgumentReader | null) => { readonly answer: Answer; readonly generics: Generics } {
    const known = this.genericsFrom(fn, {
      typeArgs: this.types.arguments(cls, Infinity, fn.context),
    });
    const { hidden = [] } = fn;
    const make = (generics: Generics): { answer: Answer; generics: Generics } => ({
      answer: this.answer({ ...type, hidden: hidden.length }, generics, fn),
      generics,
    });
    if (hidden.length === 0) {
      const made = make(known);
      return () => made;
    }
    const byTypes = new MetadataMap<{ answer: Answer; generics: Generics }>();
    return (call) => {
      const generics = known.copy();
      if (call) {
        const rest = call
          .again()
          .skip(before);
        for (const h of hidden) {
          const word = rest.word();
          if (h[0] === "type") generics.set(h[1], h[2], word);
        }
      }
      return call ? entry(byTypes, generics.all, () => make(generics)) : make(generics);
    };
  }

  /** The code of a `_read`, or of a `_modify` where there is a `set`. */
  private lendingCode(
    fn: CatalogFunction,
    place: OverridePlace,
    cls: bigint,
    get: MethodBody,
    set: MethodBody | null,
  ): bigint {
    const params = set ? fn.params.slice(0, -1) : fn.params;
    const type = set ? fn.params.at(-1)!.type : fn.result;
    // It is lent the arguments, also of a subscript whose setter is given them.
    const answers = this.answers(fn, place, cls, {
      params: params.map((p) => p.type),
      result: { k: "tuple", elements: [] },
    });
    const describe = (generics: Generics): { layout: LentLayout; metadata: bigint } => {
      const metadata = this.types.metadata(type, generics, fn.requirements);
      if (metadata === null) throw new TypeError(`cannot tell what ${shortType(type)} is`);
      return {
        metadata,
        layout: set
          ? new LentLayout([{ offset: 0, size: VWT.of(metadata).size, registers: null }])
          : this.lentLayout(type, metadata).layout,
      };
    };
    const isKnown =
      this.types.metadata(
        type,
        this.genericsFrom(fn, { typeArgs: this.types.arguments(cls, Infinity, fn.context) }),
        fn.requirements,
      ) !== null;
    const known = isKnown ? describe(answers(null).generics) : null;
    return createLendingMethod(
      (call) => {
        const { answer, generics } = answers(call);
        const { metadata, layout } = describe(generics);
        const { address, memory, vwt } = this.fresh(metadata);
        const references: Reference[] = [];
        // The call is over by the time that it ends.
        const { self } = call;
        try {
          const args = answer.receive(call, references);
          const value = this.place(
            type,
            get(self, this.written(fn, args)),
            generics,
            fn,
            new Map(),
          );
          this.moveTo(address, value);
          const lending: Lending = {
            address,
            end: () => {
              try {
                // Also if whoever changed it threw, as Swift's own does.
                if (set)
                  scopedPins(() =>
                    set(self, this.written(fn, [...args, this.toJS(address, metadata)])),
                  );
              } finally {
                vwt.destroy(address, metadata);
                keepAlive(memory);
              }
            },
          };
          return { lending, layout };
        } catch (error) {
          memory.fill(0);
          return { lending: { address, end: () => keepAlive(memory) }, layout, error };
        } finally {
          for (const r of references) r.end();
        }
      },
      known?.layout ?? null,
      known ? VWT.of(known.metadata).size : 0,
    );
  }

  /** Arguments as TypeScript writes them: those with labels are one object,
   *  where the first of them is, and `T...` is the rest. */
  private written(fn: CatalogFunction, args: readonly unknown[]): unknown[] {
    const out: unknown[] = [];
    let labels: Record<string, unknown> | null = null;
    args.forEach((value, i) => {
      const { label, type } = fn.params[i]!;
      if (label !== "") {
        if (!labels) out.push((labels = {}));
        labels[label] = value;
      } else if (variadicElement(type) && i === args.length - 1 && !labels) {
        const list = this.swift(value);
        const count = list
          ? Number(
              this.toJS(
                this.callNow("Swift.Array", "count", [], list)!.ptr,
                this.types.nominal("Swift.Int", []),
              ),
            )
          : 0;
        for (let at = 0; at < count; at++)
          out.push(this.take(this.callMember(list!, "subscript", [BigInt(at)])));
      } else out.push(value);
    });
    return out;
  }

  /** Leave a function's result where Swift looks for it. */
  private giveResult(
    call: ArgumentReader,
    layout: ResultLayout,
    to: readonly bigint[],
    result: Place,
  ): void {
    const owned = result.owned ? result : this.copy(result);
    const { address } = owned;
    const { direct, registers } = layout;
    const rest = registers === null ? to.slice(1) : to;
    layout.indirect.forEach((l, i) =>
      VWT.of(l.metadata)
        .initializeWithTake(rest[i]!, address + BigInt(l.offset), l.metadata),
    );
    if (!direct) return;
    const joint = new Uint8Array(new ArrayBuffer(Math.max(direct.size, 16)));
    const at = registers === null ? to[0]! : BigInt(ptr(joint));
    for (const p of layout.parts)
      VWT.of(p.metadata)
        .initializeWithTake(at + BigInt(p.from), address + BigInt(p.to), p.metadata);
    if (registers) call.returnValue(joint, registers);
    keepAlive(owned.memory);
  }

  /** How to read one argument of a function that Swift is calling. `isOurs`:
   *  Swift gives it away, and does not only lend it. */
  private received(
    type: SwiftType,
    isOurs: boolean,
    generics: Generics,
    fn: CatalogFunction,
  ): (call: ArgumentReader, references: Reference[], toTask: boolean) => unknown {
    if (type.k === "tuple") {
      const elements = type.elements.map((e) => this.received(e, isOurs, generics, fn));
      return (...args) => elements.map((e) => e(...args));
    }
    if (type.k === "metatype") {
      const of = this.types.metadata(type.of, generics, fn.requirements);
      if (of === null)
        throw new TypeError(`cannot tell what ${shortType(type)} is in a function's arguments`);
      const isPassed =
        type.of.k === "param" || type.of.k === "member" || type.of.k === "opaque" || isClass(of);
      return (call) => new TypeReference(isPassed ? call.word() : of);
    }
    const optional = optionalOf(type);
    const called = optional ?? type;
    if (called.k === "function")
      return this.receivedFunction(called, optional !== null, isOurs, generics, fn);
    const metadata = this.types.metadata(type, generics, fn.requirements);
    if (metadata === null)
      throw new TypeError(`cannot tell what ${shortType(type)} is in a function's arguments`);
    if (!isOurs && type.k !== "inout" && !VWT.of(metadata).isCopyable)
      throw new TypeError(
        `TypeScript is only lent a ${this.types.name(metadata)}, which cannot be copied`,
      );
    const abi = this.byAddress(type) ? null : valueAbi(this.rt, metadata);
    const from = (address: bigint): unknown => {
      if (!isOurs) return this.toJS(address, metadata);
      const vwt = VWT.of(metadata);
      const own = this.rt.alloc(Math.max(vwt.stride, 1), vwt.alignment);
      vwt.initializeWithTake(own, address, metadata);
      return this.take(this.managed(own, metadata));
    };
    return (call, references, toTask) => {
      if (abi?.registers) {
        const bytes = call.value(Math.max(abi.size, 1), abi.registers);
        const value = from(BigInt(ptr(bytes)));
        keepAlive(bytes);
        return value;
      }
      const address = call.word();
      if (type.k !== "inout") return from(address);
      const reference = this.reference(address, metadata, toTask);
      references.push(reference);
      return reference.object;
    };
  }

  /** The same for a function of Swift's, or an optional one. */
  private receivedFunction(
    type: FunctionType,
    isOptional: boolean,
    isOurs: boolean,
    generics: Generics,
    fn: CatalogFunction,
  ): (call: ArgumentReader, references: Reference[]) => unknown {
    const signature: CatalogFunction = {
      symbol: "",
      context: fn.context,
      kind: "function",
      generics: fn.generics,
      requirements: fn.requirements,
      result: type.result,
      params: type.params.map((p, i) => ({
        label: "",
        type: p,
        ...(type.consumes?.includes(i) ? { consumed: true as const } : {}),
      })),
      ...(type.throws ? { throws: true as const } : {}),
      ...(type.thrown ? { thrown: type.thrown } : {}),
      ...(type.async ? { async: true as const } : {}),
      ...(type.nonsending ? { nonsending: true as const } : {}),
    };
    const metadata = this.types.functionMetadata();
    return (call, references) => {
      const words = new BigUint64Array([call.word(), call.word()]);
      if (isOptional && words[0] === 0n) return null;
      const address = BigInt(ptr(words));
      // One that must not escape can have its context on its caller's stack.
      const isLent = !isOptional && !type.escaping;
      const value = isLent ? null : SwiftValue.copying(address, metadata, this.rt);
      if (isOurs)
        VWT.of(metadata)
          .destroy(address, metadata);
      let ended = false;
      const run = (...args: unknown[]): unknown => {
        if (ended)
          throw new Error(
            "a closure that cannot escape can be called only while the function runs that it was given to",
          );
        if (args.length !== type.params.length)
          throw new TypeError(
            `the closure takes ${type.params.length} arguments, not ${args.length}`,
          );
        const [code, context] = value ? nativeWords(value.ptr, 2) : words;
        return this.take(
          this.invoke(
            signature,
            new Map(args.entries()),
            { samples: new Map(), closure: { function: code!, context: context! } },
            generics.copy(),
          ),
        );
      };
      if (isLent)
        references.push({
          object: run,
          end: () => {
            ended = true;
          },
        });
      return run;
    };
  }

  /** An `inout` argument, for as long as the call lasts: `value` is all of it,
   *  and a Swift value's members act on it where it is. */
  private reference(address: bigint, metadata: bigint, toTask: boolean): Reference {
    let ended = false;
    const live = <T>(use: () => T): T => {
      if (ended) throw new Error("an inout argument can be used only while its closure runs");
      return use();
    };
    const whole = {
      get: (): unknown => this.toJS(address, metadata),
      set: (value: unknown): void => {
        const place = this.placeAs(metadata, value);
        VWT.of(metadata)
          .assignWithCopy(address, place.address, metadata);
        if (place.owned)
          VWT.of(metadata)
            .destroy(place.address, metadata);
      },
    };
    const converted = this.isConverted(metadata) || this.options.unbox?.(address, metadata);
    const inPlace = new SwiftValue(address, metadata, this.rt, { unmanaged: true });
    if (toTask) this.lentToTask.add(inPlace);
    const members = converted || !this.options.wrap ? {} : (this.options.wrap(inPlace) as object);
    const object = new Proxy(
      {},
      {
        get: (_target, key) =>
          live(() => (key === "value" ? whole.get() : Reflect.get(members, key))),
        set: (_target, key, value) =>
          live(() => {
            if (key !== "value") return Reflect.set(members, key, value);
            whole.set(value);
            return true;
          }),
        has: (_target, key) => key === "value" || Reflect.has(members, key),
      },
    );
    return {
      object,
      end: () => {
        ended = true;
      },
    };
  }

  /** A borrowed Swift value as TypeScript sees it. */
  toJS(address: bigint, metadata: bigint): unknown {
    const boxed = this.options.unbox?.(address, metadata);
    if (boxed) return boxed.value;
    const fields = this.cStructFields(metadata);
    if (fields)
      return Object.fromEntries(
        fields.map((f) => [f.name, this.toJS(address + BigInt(f.offset), f.metadata)]),
      );
    if (this.types.isExistential(metadata)) return this.opened(address, metadata);
    if (this.types.isTuple(metadata))
      return tupleElements(metadata).map((e) => this.toJS(address + BigInt(e.offset), e.metadata));
    const vwt = VWT.of(metadata);
    const scalar = this.scalars.get(metadata);
    if (scalar) return scalar.read(new DataView(nativeBytes(address, scalar.size).slice().buffer));
    if (metadata === this.string || metadata === this.character) return readSwiftString(address);
    if (this.types.isA(metadata, OPTIONAL)) {
      const payload = this.types.arguments(metadata, 1)[0]!;
      return (
        VWT.of(payload)
          .getEnumTagSinglePayload(address, 1, payload) !== 0
          ? null
          : this.toJS(address, payload)
      );
    }
    const copy = this.rt.alloc(Math.max(vwt.stride, 1), vwt.alignment);
    vwt.initializeWithCopy(copy, address, metadata);
    const value = this.managed(copy, metadata);
    return this.options.wrap ? this.options.wrap(value) : value;
  }

  /** What an `any P` holds. */
  private opened(address: bigint, metadata: bigint): unknown {
    const type = this.types.held(address, metadata);
    const vwt = VWT.of(type);
    const held = this.rt.alloc(Math.max(vwt.stride, 1), vwt.alignment);
    this.types.cast(held, type, address, metadata, false);
    return this.take(this.managed(held, type));
  }

  /** The fields of a C struct, which TypeScript sees as a plain object, and so
   *  an enum of C's: in memory it is its raw value (`CCompatibleEnumImplStrategy`,
   *  lib/IRGen/GenEnum.cpp). */
  private cStructFields(metadata: bigint): CStructField[] | null {
    let fields = this.cStructs.get(metadata);
    if (fields === undefined) {
      fields = null;
      const raw = this.types.rawOf(metadata);
      if (raw)
        fields = [{ name: "rawValue", offset: 0, metadata: this.types.nominal(raw.type, []) }];
      else if (this.types.qualifiedName(metadata).module === "__C") {
        const names = readFieldDescriptor(metadata)?.records.map((r) => r.name);
        const layout = structMembers(this.rt, metadata);
        if (
          names &&
          names.length > 0 &&
          layout?.complete &&
          hiddenBytes(layout.members, VWT.of(metadata)).length === 0
        )
          fields = layout.members.map((m, i) => ({ ...m, name: names[i]! }));
      }
      this.cStructs.set(metadata, fields);
    }
    return fields;
  }

  private readonly cStructs = new Map<bigint, CStructField[] | null>();

  // ── Defaults and enum cases ───────────────────────────────────

  private readonly constants = new Map<string, unknown>();

  /** Whether everything a default's function has to be told is known. */
  private canGive({ default: given }: CatalogParam, generics: Generics): boolean {
    if (given?.k !== "call") return true;
    return (
      this.defaultGenerics(this.catalog.defaults[given.symbol]!, given.generics, generics)
        .params.flat()
        .every((m) => m !== undefined)
    );
  }

  /** The generic arguments of a function that gives a default: those of the
   *  type both are in, and of the function's own, those it shares. */
  private defaultGenerics(
    fn: CatalogFunction,
    shared: readonly number[],
    generics: Generics,
  ): Generics {
    const out = new Generics(fn.generics);
    const own = shared.length > 0 ? fn.generics.length - 1 : fn.generics.length;
    fn.generics.forEach((count, depth) => {
      for (let i = 0; i < count; i++) {
        const metadata =
          depth < own
            ? generics.get(depth, i)
            : generics.get(generics.params.length - 1, shared[i]!);
        if (metadata !== undefined) out.set(depth, i, metadata);
      }
    });
    return out;
  }

  private defaultValue(p: CatalogParam, generics: Generics): unknown {
    const given = p.default!;
    if (given.k === "literal") return given.value;
    const constant = this.constants.get(given.symbol);
    if (constant !== undefined) return constant;
    const fn = this.catalog.defaults[given.symbol]!;
    const types = fn.params.map((q, i): [number, unknown] => {
      if (q.type.k !== "metatype") throw new Error(`${fn.symbol} takes something other than types`);
      const metadata = generics.get(generics.params.length - 1, given.generics[i]!);
      return [i, new TypeReference(metadata ?? null)];
    });
    const its = this.defaultGenerics(fn, given.generics, generics);
    // `T.self`: which type it is says more than the value, which may be nothing.
    if (fn.result.k === "metatype") {
      return new TypeReference(
        fn.result.of.k === "opaque"
          ? this.opaqueResult(fn, its)
          : this.types.metadata(fn.result.of, its, fn.requirements),
      );
    }
    const value = now(this.invoke(fn, new Map(types), { samples: new Map() }, its));
    if (fn.generics.length === 0) this.constants.set(given.symbol, value);
    return value;
  }

  private enumCase(
    metadata: bigint,
    name: string,
    args: readonly unknown[] | null,
    context: string,
  ): Place | null {
    const info = enumCase(metadata, name);
    if (!info || info.hasType !== (args !== null)) return null;
    const { address, memory, vwt } = this.fresh(metadata);
    if (info.hasType) {
      const payload = this.carriedBy(info, metadata);
      const values = this.caseValues(context, name, args!, metadata);
      if (info.isIndirect) {
        const box = this.rt.core.swift_allocBox(payload) as bigint;
        this.payload(this.rt.core.swift_projectBox(box) as bigint, payload, values);
        nativeWords(address, 1)[0] = box;
      } else this.payload(address, payload, values);
    }
    vwt.destructiveInjectEnumTag(address, info.index, metadata);
    return { address, metadata, owned: true, memory };
  }

  /** The type of what an enum's case carries. */
  private carriedBy(info: NonNullable<ReturnType<typeof enumCase>>, metadata: bigint): bigint {
    const type = this.rt.typeByMangledName(
      info.typeNameAddress,
      symbolicMangledNameLength(info.typeNameAddress),
      info.contextDescriptor,
      metadata + 16n,
    );
    if (type === 0n)
      throw new TypeError(
        `this macOS does not have the type that ${this.types.name(metadata)}.${info.name} carries`,
      );
    return type;
  }

  /** Which case an enum has, and what that carries: nothing, one value, or an
   *  array of several (`EnumImpl`, stdlib/public/runtime/ReflectionMirror.cpp:634). */
  caseOf(value: SwiftValue): { readonly name: string; readonly value: unknown } {
    const { metadata } = value;
    if (!this.types.isEnum(metadata))
      throw new TypeError(`${this.types.name(metadata)} is not an enum`);
    if (!VWT.of(metadata).isCopyable)
      throw new TypeError(
        `${this.types.name(metadata)} cannot be copied, so its case cannot be taken apart`,
      );
    const { address, vwt, memory } = this.fresh(metadata);
    const info = enumCase(metadata, vwt.getEnumTag(value.ptr, metadata));
    if (!info || info.name === null)
      throw new TypeError(`${this.types.name(metadata)} does not say what its cases are called`);
    if (!info.hasType) return { name: info.name, value: undefined };
    const carried = this.carriedBy(info, metadata);
    vwt.initializeWithCopy(address, value.ptr, metadata);
    keepAlive(value);
    vwt.destructiveProjectEnumData(address, metadata);
    try {
      const at = info.isIndirect
        ? (this.rt.core.swift_projectBox(nativeWord(address)) as bigint)
        : address;
      const held = this.toJS(at, carried);
      // One value with a label is a tuple of one, which Swift has nowhere else.
      return {
        name: info.name,
        value:
          this.types.tupleElements(carried)?.length === 1 ? (held as readonly unknown[])[0] : held,
      };
    } finally {
      if (info.isIndirect) this.rt.release(nativeWord(address));
      else
        VWT.of(carried)
          .destroy(address, carried);
      keepAlive(memory);
    }
  }

  /** A case's values, with its defaults for those left out. */
  private caseValues(
    context: string,
    name: string,
    args: readonly unknown[],
    metadata: bigint,
  ): readonly unknown[] {
    const params = this.catalog.cases[context]?.[name];
    if (!params) return args;
    const labels = args.length === 1 && isPlainObject(args[0]) ? args[0] : null;
    const generics = new Generics([params.length]);
    this.types
      .arguments(metadata, params.length)
      .forEach((m, i) => {
        generics.set(0, i, m);
      });
    return params.map((p, i) => {
      const given = labels ? labels[p.label] : args[i];
      if (given !== undefined) return given;
      if (!p.default) throw new TypeError(`.${name} needs ${p.label || `value ${i + 1}`}`);
      return this.defaultValue(p, generics);
    });
  }

  /** Write a case's associated values, in order or by label. */
  private payload(address: bigint, metadata: bigint, args: readonly unknown[]): void {
    const tuple = this.types.tupleElements(metadata);
    const elements = tuple ?? [{ label: "", offset: 0n, metadata }];
    const labels =
      args.length === 1 &&
      isPlainObject(args[0]) &&
      (tuple === null || elements.every((e) => e.label in (args[0] as object)))
        ? args[0]
        : null;
    const values = labels
      ? tuple === null
        ? Object.values(labels)
        : elements.map((e) => labels[e.label])
      : args;
    if (values.length !== elements.length)
      throw new TypeError(`takes ${elements.length} values, not ${values.length}`);
    elements.forEach((e, i) => {
      this.moveTo(address + e.offset, this.placeAs(e.metadata, values[i]));
    });
  }

  private keep(place: Place): SwiftValue {
    const vwt = VWT.of(place.metadata);
    const address = this.rt.alloc(Math.max(vwt.stride, 1), vwt.alignment);
    this.moveTo(address, place);
    return this.managed(address, place.metadata);
  }
}

/** The parameter a trailing closure is for (SE-0286's forward scan): the next
 *  function-typed one, passing over an optional one if a later one needs it. */
function trailingClosure(
  params: readonly CatalogParam[],
  given: ReadonlyMap<number, unknown>,
): number | null {
  const open = params.flatMap((p, i) => (!given.has(i) && functionType(p.type) ? [i] : []));
  for (const [n, i] of open.entries()) {
    if (
      params[i]!.default &&
      open
        .slice(n + 1)
        .some((j) => !params[j]!.default)
    )
      continue;
    return i;
  }
  return null;
}
