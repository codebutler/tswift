/**
 * What the runtime needs to call a framework's functions.
 *
 * Each entry is one overload: its symbol, its exact types, and what only the
 * interface says about it — default arguments, and how overloads rank. The
 * runtime binds arguments to these; it knows no function by name.
 */
import type { ImportedKind, ImportedRaw } from "./imported-names";
import type { EnumCase } from "./swift-declarations";
import type { AttributeNode, DeclNode, ExprNode, ParameterNode } from "./compiler-tree";
import {
  attribute,
  availability,
  isLent,
  isPublic,
  isSource,
  namesOf,
  setterOf,
  symbolOf,
  type Availability,
  type Declarations,
  type NominalKind,
  type Scope,
} from "./declarations";
import type { ClassBound, Passing } from "./passing";
import {
  demangleTrees,
  functionFromTree,
  SUBSCRIPT,
  type CatalogSkip,
  type FunctionSymbol,
  type SymbolCatalog,
} from "./symbol-catalog";
import { resultOf, unwrapped } from "./swift-source";
import {
  child,
  nominalName,
  typeKey,
  UnsupportedType,
  type Requirement,
  type SwiftType,
} from "./swift-type";
import type { ClientFunctions } from "./client-functions";
import { unnamed, type GenericNames } from "./generic-names";
import {
  hiddenArguments,
  hiddenNames,
  passedBefore,
  witnessArguments,
  type HiddenArgument,
  type PassedValue,
} from "./hidden-arguments";
import { literalValue, type Literal } from "./client-library";

export interface CatalogParam {
  /** "" when the argument has no label. */
  readonly label: string;
  readonly type: SwiftType;
  /** The function takes ownership of its argument. */
  readonly consumed?: true;
  readonly default?: CatalogDefault;
  /** Why the declared default cannot be used; the argument is then required. */
  readonly noDefault?: string;
}

export type CatalogDefault =
  | { readonly k: "literal"; readonly value: Literal }
  /** What calling a function gives, one of the catalog's `defaults`.
   *  `generics`: which of the parameters of the function whose default this is
   *  each of its own is. */
  | { readonly k: "call"; readonly symbol: string; readonly generics: readonly number[] };

export interface CatalogFunction {
  readonly symbol: string;
  /** The module of the client library `symbol` is in, for a function Apple
   *  ships only as source. */
  readonly client?: string;
  readonly context: string;
  /** A property's setter is a function of its own, called `name=`. */
  readonly kind: "function" | "getter" | "setter";
  /** The symbol that says which type a getter's `some P` is. */
  readonly descriptor?: string;
  readonly isStatic?: true;
  readonly throws?: true;
  /** What it throws, `throws(E)`, when not any error. */
  readonly thrown?: SwiftType;
  /** `symbol` is then code only a Swift task can run; that with `Tu` after it
   *  says how (`AsyncFunctionPointer`, docs/ABI/Mangling.rst). */
  readonly async?: true;
  /** It is given the actor to run on, before its arguments. */
  readonly nonsending?: true;
  /** In the order they are written. */
  readonly params: readonly CatalogParam[];
  /** The order they are passed in, where that is another: the setter of a
   *  subscript takes what it assigns first. */
  readonly passed?: readonly number[];
  readonly result: SwiftType;
  readonly mutating?: true;
  /** It takes ownership of the value it is called on. */
  readonly consuming?: true;
  /** Only for making a builder's block. */
  readonly internal?: true;
  /** How the value or type it is called on is passed: the address of a value,
   *  a value itself, an object reference, or metadata. */
  readonly self?: "address" | "value" | "reference" | "metatype";
  /** Generic parameters at each depth, the enclosing types' first. */
  readonly generics: readonly number[];
  /** How many of those depths are of the class whose metatype it is called on. */
  readonly ofType?: number;
  /** A protocol's requirement, not what an extension gives every conformer. */
  readonly requirement?: true;
  /** What it is passed after its arguments, when anything. */
  readonly hidden?: readonly HiddenArgument[];
  /** The whole generic signature. */
  readonly requirements: readonly Requirement[];
  /** What a closure's result builder says of what it returns: the content of
   *  a `TabContentBuilder<Value>` has `Value` as its `TabValue`. Swift infers
   *  from it, and nothing is passed for it. */
  readonly learned?: readonly (Requirement & { readonly k: "same" })[];
  /** How a class that extends its own can override it. */
  readonly open?: Overriding;
  /** Overloads Swift considers only when no other fits. */
  readonly disfavored?: true;
  readonly deprecated?: true;
  /** macOS version it appeared in, when not the oldest supported. */
  readonly introduced?: string;
}

/** A place in a class for the code of a method. */
export interface OverridePlace {
  /** Its method descriptor (`Tq`, docs/ABI/Mangling.rst). */
  readonly symbol: string;
  /** What the code is passed before its hidden arguments, if there are any, as
   *  the function's own types cannot be known without those; and if it is
   *  async, as all of it has to fit the registers then. */
  readonly before?: readonly PassedValue[];
}

/** Which places an override goes to. */
export interface Overriding {
  /** None if Swift only ever asks for what lends the value. */
  readonly method?: OverridePlace;
  /** Of a getter, what lends the value to whoever reads it. */
  readonly read?: OverridePlace;
  /** Of a setter, what lends it to whoever changes it in place. */
  readonly modify?: OverridePlace;
}

/** A class that others can extend: what of it they cannot override. */
export interface OpenClass {
  /** By name, why, where it is not because it is not `open`. */
  readonly closed: Readonly<Record<string, string>>;
  /** The descriptors of what it overrides itself, and closes. */
  readonly final: readonly string[];
}

/** What the names of the client library's modules start with. */
const CLIENT = "BS_";
const isClient = (fn: FunctionSymbol): boolean => fn.module.startsWith(CLIENT);
const SELF: SwiftType = { k: "param", depth: 0, index: 0 };

/**
 * How several values in a builder become one.
 * - `tuple`: a type whose `init` takes them as one tuple, `TupleView((a, b))`.
 * - `pack`: a type with a parameter for each, that stores them as a tuple.
 * - `builder`: the builder's own `buildBlock` for that many.
 */
export interface Block {
  readonly k: "tuple" | "pack" | "builder";
  readonly type: string;
}

export interface CatalogInput {
  readonly declarations: Declarations;
  readonly passing: Passing;
  readonly symbols: Pick<SymbolCatalog, "get" | "has" | "like" | "named">;
  readonly client: ClientFunctions;
  readonly names: GenericNames;
  /** The LLVM type and arguments of each function the interfaces declare, by
   *  symbol. */
  readonly defined: ReadonlyMap<string, string>;
  /** The protocols of a property's `some P`, by its USR. */
  readonly some: (usr: string) => readonly string[] | undefined;
}

/** What only a declaration says of a function. */
interface Declared {
  /** The module whose interface has it. */
  readonly module: string;
  readonly node: DeclNode;
  /** The function, or the property that `node` is an accessor of. */
  readonly owner: DeclNode;
  /** The function's or, for a property, its accessor's. */
  readonly signature: Signature;
  readonly available: Availability;
  readonly params: readonly ParameterNode[];
}

/** Generic parameters by depth, and what they have to satisfy. */
interface Signature {
  readonly generics: readonly number[];
  readonly requirements: readonly Requirement[];
}

/** Whether a name is an operator's (`isOperator`, include/swift/AST/Identifier.h). */
const isOperator = (name: string): boolean => !/^[\p{L}_$]/u.test(name);

/** What an interface declares that is used in another way than by calling it. */
const NOT_CALLED: Readonly<Record<string, string>> = { macro_decl: "a macro" };

export class FunctionCatalogBuilder {
  readonly blocks = new Map<string, Block>();
  /** Which protocols' values each builder takes, and what it makes of nothing. */
  private readonly builders: {
    readonly builder: string;
    readonly protocol: string;
    readonly isOwn: boolean;
  }[] = [];
  private readonly emptyOf = new Map<string, string>();
  readonly skipped: CatalogSkip[] = [];
  /** The functions that give the defaults that are not literals. */
  readonly defaults = new Map<string, CatalogFunction>();
  /** Those that give key paths, by context and property. */
  readonly paths = new Map<string, Map<string, CatalogFunction[]>>();
  /** The classes that are `open`. */
  readonly open = new Map<
    string,
    { readonly closed: Record<string, string>; readonly final: string[] }
  >();
  /** What the compiler's tree calls a function, by its symbol. */
  private readonly own = new Map<string, FunctionSymbol | string>();
  /** What each override overrides, by USR. */
  private readonly overridden = new Map<string, readonly string[]>();

  constructor(private readonly input: CatalogInput) {
    const symbols = new Set<string>();
    const add = (node: DeclNode): void => {
      const symbol = symbolOf(node);
      if (symbol) symbols.add(symbol);
      if (node.usr && node.override) this.overridden.set(node.usr, node.override);
      node.accessors?.forEach(add);
    };
    for (const scope of input.declarations.scopes)
      for (const m of scope.members) if (m.usr && (m.params || m.accessors)) add(m);
    const all = [...symbols];
    demangleTrees(all).forEach((tree, i) => {
      try {
        const fn = functionFromTree(all[i]!, tree);
        if (fn) this.own.set(all[i]!, this.named(fn));
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
        this.own.set(all[i]!, e.message);
      }
    });
  }

  /** `fn` with the names that exported symbols use. */
  private named(fn: FunctionSymbol): FunctionSymbol {
    const d = this.input.declarations;
    const type = (t: SwiftType): SwiftType => d.renamedType(t);
    const requirements = (all: readonly Requirement[]): Requirement[] =>
      all.map((r) =>
        r.k === "conforms"
          ? { ...r, type: type(r.type), protocol: d.name(r.protocol) }
          : r.k === "layout"
            ? { ...r, type: type(r.type) }
            : { ...r, type: type(r.type), to: type(r.to) },
      );
    return {
      ...fn,
      module: d.moduleName(fn.module),
      context: fn.context.includes(".") ? d.name(fn.context) : d.moduleName(fn.context),
      params: fn.params.map(type),
      result: type(fn.result),
      ...(fn.thrown ? { thrown: type(fn.thrown) } : {}),
      requirements: requirements(fn.requirements),
      extensionRequirements: requirements(fn.extensionRequirements),
    };
  }

  /** The exported function that `node` declares. */
  private exported(node: DeclNode, owner: DeclNode, scope: Scope): FunctionSymbol | null {
    const symbol = symbolOf(node);
    if (symbol === null) return this.exportedToC(node, owner, scope);
    // What is called for a protocol's requirement finds the implementation, and
    // so does what is for a method that can be overridden.
    const isRequirement = scope.nominal?.kind === "protocol";
    const thunk = this.input.symbols.get(`${symbol}Tj`);
    if (thunk) return thunk;
    const direct = isRequirement ? undefined : this.input.symbols.get(symbol);
    if (direct) return direct;
    const own = this.own.get(symbol);
    if (typeof own === "string") throw new UnsupportedType(own);
    if (own === undefined) return null;
    // What moved between modules keeps its first one's symbols.
    const homes = [
      own.module,
      ...scope.chain.flatMap((n) =>
        (n.attrs ?? []).flatMap((a) =>
          a._kind === "originally_defined_in_attr" && a.mangling_module ? [a.mangling_module] : [],
        ),
      ),
    ];
    const like = (as: Partial<FunctionSymbol>): readonly FunctionSymbol[] =>
      this.input.symbols.like({ ...own, ...as }, homes);
    const virtual = isRequirement ? [] : like({ overridable: true });
    const found = virtual.length > 0 ? virtual : like(isRequirement ? { requirement: true } : {});
    if (found.length > 1) throw new UnsupportedType("overloads that this cannot tell apart");
    return found[0] ?? null;
  }

  /** The same for what C and Objective-C can call too, which goes by the name
   *  it has there. */
  private exportedToC(node: DeclNode, owner: DeclNode, scope: Scope): FunctionSymbol | null {
    const { declarations, symbols } = this.input;
    const params = (node.params?.params ?? [])
      .map((p) => typeKey(declarations.type(p.interface_type!)))
      .join();
    const isSubscript = owner._kind === "subscript_decl";
    const name = isSubscript ? SUBSCRIPT[node.set ? "setter" : "getter"] : (nameOf(node) ?? "");
    const labels = [...(isSubscript && node.set ? [""] : []), ...labelsOf(owner)].join();
    const found = symbols
      .named(scope.context, name)
      .filter(
        (f) =>
          f.kind === "function" &&
          f.labels.join() === labels &&
          f.params
            .map((p) => typeKey(p))
            .join() === params,
      );
    const virtual = found.filter((f) => f.overridable);
    const [one, ...others] = virtual.length > 0 ? virtual : found;
    return one && others.length === 0 ? one : null;
  }

  /** The function to call for `node`: an exported one, or the client library's
   *  for one that is compiled into its callers. */
  private callable(node: DeclNode, owner: DeclNode, scope: Scope): FunctionSymbol {
    // A symbol of the same name is an older function, which can differ.
    const isOnlyLent = isLent(owner) && !node.set;
    if (!isSource(owner) && !isSource(node) && !(isOnlyLent && owner.override === undefined)) {
      const found = this.exported(node, owner, scope);
      if (found) return owner === node ? found : { ...found, ...this.effects(node) };
      const from = isOnlyLent ? owner : node;
      const { override } = from;
      // `Knife()` is not what `Tool()` leads to.
      if (override === undefined || node._kind === "constructor_decl")
        throw new UnsupportedType("no symbol");
      if (override.some((usr) => usr.startsWith("c:")))
        throw new UnsupportedType("Objective-C's, which `asObjC(object, Class)` has");
      throw new Overrides(
        symbolOf(node)!,
        override.map((usr) => this.input.client.symbolOf(usr) ?? symbolOf({ ...from, usr })!),
      );
    }
    const fn = {
      ...this.input.client.call(scope.module, node.set ? node : owner),
      context: scope.context,
    };
    if (owner._kind === "subscript_decl") {
      return node.set
        ? { ...fn, name: SUBSCRIPT.setter, assigns: true, labels: ["", ...labelsOf(owner)] }
        : { ...fn, name: SUBSCRIPT.getter, labels: labelsOf(owner) };
    }
    const kind = owner._kind !== "var_decl" ? "function" : node.set ? "setter" : "getter";
    return {
      ...fn,
      name: nameOf(owner)!,
      kind,
      ...(kind === "function" ? { labels: labelsOf(owner) } : {}),
    };
  }

  /** Whether an accessor is async, or throws, which its symbol does not say: a
   *  getter's is of the property's type. Its declaration's is a function of `self`. */
  private effects(accessor: DeclNode): Pick<FunctionSymbol, "async" | "throws" | "thrown"> {
    const type = unwrapped(
      resultOf(unwrapped(this.input.declarations.tree(accessor.interface_type!))),
    );
    const isTyped = child(type, "TypedThrowsAnnotation") !== undefined;
    return {
      throws: isTyped || child(type, "ThrowsAnnotation") !== undefined,
      ...(isTyped ? { thrown: this.input.declarations.type(accessor.thrown_type!) } : {}),
      ...(child(type, "AsyncAnnotation") ? { async: true as const } : {}),
    };
  }

  /** The cases an enum declares. */
  cases(scope: Scope): EnumCase[] {
    return scope.members.flatMap((m): EnumCase[] => {
      if (m._kind !== "enum_element_decl" || availability([m]).unavailable) return [];
      const named = { name: nameOf(m)!, ...introducedAt(availability([m]).introduced) };
      try {
        const payload = (m.params?.params ?? []).map((p, i): CatalogParam => ({
          label: p.apiName ?? "",
          type: this.input.declarations.type(p.interface_type!),
          ...this.withDefault(scope.module, m, p, i),
        }));
        return [{ ...named, payload }];
      } catch (e) {
        if (e instanceof UnsupportedType) return [{ ...named, payload: null }];
        throw e;
      }
    });
  }

  /** Name the protocols of a `some P` result, which its symbol does not.
   *  `node`: the function, or the property with its getter's result. */
  private described(fn: CatalogFunction, node: DeclNode): CatalogFunction {
    if (fn.result.k !== "opaque") return fn;
    const { declarations } = this.input;
    const opaque = node.opaque_result_decl;
    const own = declarations.depths(opaque).length - 1;
    const protocols = opaque
      ? declarations
          .requirements(opaque.reqs)
          .flatMap((r) =>
            r.k === "conforms" && r.type.k === "param" && r.type.depth === own ? [r.protocol] : [],
          )
      : (this.input.some(node.usr!) ?? []).map((p) => declarations.protocol(p));
    const some: SwiftType = { k: "opaque", protocols };
    const declared = declarations.type(node.result ?? node.interface_type!);
    return {
      ...fn,
      result: declared.k === "opaque" ? some : { k: "opaque", type: replaced(declared, some) },
    };
  }

  /** The entry for `fn`. `declared` is absent for one that only the client
   *  library has, whose symbol says all there is but the names of its own
   *  generic parameters. */
  private entry(
    fn: FunctionSymbol,
    declared?: Declared,
    own: readonly (string | null)[] = [],
  ): CatalogFunction {
    const twice = fn.labels.find((l, i) => l !== "" && fn.labels.indexOf(l) !== i);
    if (twice !== undefined)
      throw new UnsupportedType(`two arguments labelled ${twice}, which an object cannot hold`);
    const { declarations } = this.input;
    const owner = this.context(fn.context);
    const { generics: depths, requirements: known } =
      declared?.signature ?? this.signature(owner, fn, own.length);
    const requirements = known.map((r): Requirement =>
      r.k === "conforms" || r.k === "layout"
        ? { ...r, type: this.qualified(r.type, known) }
        : { ...r, type: this.qualified(r.type, known), to: this.qualified(r.to, known) },
    );
    const qualified = (t: SwiftType): SwiftType => this.qualified(t, requirements);
    const classBound: ClassBound = (t) =>
      requirements.some(
        (r) =>
          typeKey(r.type) === typeKey(t) &&
          (r.k === "layout" ||
            r.k === "superclass" ||
            (r.k === "conforms" && declarations.isClassBound(r.protocol))),
      );
    const lowered = (t: SwiftType): SwiftType => this.lowered(qualified(t), classBound);
    const node = declared?.node;
    const isMutating =
      (node?._kind === "func_decl" || (node?._kind === "accessor_decl" && fn.kind !== "getter")) &&
      !fn.isStatic &&
      node.implicit_self_decl?.inout === true;
    const self = this.selfPassing(fn, owner.kind, isMutating, classBound, requirements);
    const ofType = owner.kind === "class" && self.self === "metatype" ? owner.generics.length : 0;
    const hidden = this.hidden(
      fn,
      { generics: depths, requirements },
      declared
        ? this.ownNames(fn, declared, depths.length > owner.generics.length ? depths.at(-1)! : 0)
        : own,
    );
    const builders = fn.params.map((_, i) => this.builderOf(declared?.params[i]?.attrs ?? []));
    const learned = fn.params.flatMap((p, i) => this.learned(p, builders[i] ?? null));
    const introduced = newer(declared?.available.introduced, fn.introduced);
    const indices = fn.params.map((_, i) => i);
    const written = fn.assigns ? [...indices.slice(1), 0] : indices;
    const isConsuming =
      node?._kind === "func_decl" &&
      ["consuming_attr", "legacy_consuming_attr"].some((a) => attribute(node, a));
    return {
      symbol: fn.symbol,
      ...(isClient(fn) ? { client: fn.module.slice(CLIENT.length) } : {}),
      ...(fn.descriptor ? { descriptor: fn.descriptor } : {}),
      context: fn.context,
      kind: fn.kind,
      ...(fn.isStatic ? { isStatic: true as const } : {}),
      ...(fn.throws ? { throws: true as const } : {}),
      ...(fn.thrown ? { thrown: lowered(fn.thrown) } : {}),
      ...(fn.async ? { async: true as const } : {}),
      ...([node, declared?.owner].some((n) => n && attribute(n, "nonisolated_attr")?.nonsending)
        ? { nonsending: true as const }
        : {}),
      params: written.map((i) => {
        const p = fn.params[i]!;
        const type = lowered(p);
        const isFree =
          type.k === "function" &&
          type.result.k === "param" &&
          !requirements.some((r) => typeKey(r.type) === typeKey(type.result));
        const parameter = declared?.params[i];
        return {
          label: fn.labels[i]!,
          type:
            isFree && builders[i] ? ({ ...type, builder: builders[i].name } as SwiftType) : type,
          ...(fn.consumes[i] ? { consumed: true as const } : {}),
          ...(parameter && node ? this.withDefault(declared!.module, node, parameter, i) : {}),
        };
      }),
      ...(fn.assigns
        ? {
            passed: [
              fn.params.length - 1,
              ...written
                .slice(0, -1)
                .map((_, i) => i),
            ],
          }
        : {}),
      result: lowered(fn.result),
      ...(isMutating ? { mutating: true as const } : {}),
      ...(isConsuming ? { consuming: true as const } : {}),
      ...self,
      generics: depths,
      ...(ofType > 0 ? { ofType } : {}),
      ...(fn.requirement ? { requirement: true as const } : {}),
      ...(hidden.length > 0 ? { hidden } : {}),
      requirements,
      ...(learned.length > 0 ? { learned } : {}),
      ...(declared && owner.kind === "class"
        ? this.overriding(fn, declared, {
            hidden,
            generics: depths,
            requirements,
            result: fn.result,
          })
        : {}),
      ...(declared && attribute(declared.owner, "disfavored_overload_attr")
        ? { disfavored: true as const }
        : {}),
      ...(declared?.available.deprecated ? { deprecated: true as const } : {}),
      ...(introduced ? { introduced } : {}),
    };
  }

  /** Whether a class can override a member of one that it extends, and how. */
  private overriding(
    fn: FunctionSymbol,
    { node, owner }: Declared,
    {
      hidden,
      generics,
      requirements,
      result,
    }: Pick<CatalogFunction, "generics" | "requirements" | "result"> & {
      readonly hidden: readonly HiddenArgument[];
    },
  ): Pick<CatalogFunction, "open"> {
    const own = this.open.get(fn.context);
    if (node.access !== "open" || !own) return {};
    const place = (
      of: DeclNode | undefined,
      symbol = of && symbolOf(of),
    ): OverridePlace | undefined => {
      if (!symbol || !this.input.symbols.has(`${symbol}Tq`)) return undefined;
      const type = this.input.defined.get(symbol);
      return {
        symbol: `${symbol}Tq`,
        ...(type !== undefined && (fn.async || hiddenNames(type).length > 0)
          ? { before: passedBefore(type) }
          : {}),
      };
    };
    const method = place(node, isClient(fn) ? symbolOf(node) : fn.body);
    const read = node.get ? place(owner.accessors?.find((a) => a._read)) : undefined;
    const modifies = node.set ? owner.accessors?.find((a) => a._modify) : undefined;
    const modify = place(modifies);
    // Those of its class are known from the class.
    const outer = this.input.names.depths(fn.context).length;
    const isTold = generics
      .slice(outer)
      .every((count, i) =>
        Array.from(
          { length: count },
          (_, index) => ({ k: "param", depth: outer + i, index }) as const,
        )
          .every(
            (p) =>
              hidden.some((h) => h[0] === "type" && h[1] === p.depth && h[2] === p.index) ||
              requirements.some((r) => r.k === "same" && typeKey(r.type) === typeKey(p)),
          ),
      );
    const why = attribute(owner, "objc_attr")
      ? "Objective-C can call it too, and would call the superclass's"
      : (!method && !read) || (modifies && !modify)
        ? "no library says where it is"
        : result.k === "opaque"
          ? "only Swift's compiler can make a `some P`"
          : !isTold
            ? "it is not told what its types are"
            : null;
    if (why !== null) {
      own.closed[nameOf(owner)!] = why;
      return {};
    }
    return {
      open: {
        ...(method ? { method } : {}),
        ...(read ? { read } : {}),
        ...(modify ? { modify } : {}),
      },
    };
  }

  /** Record that a class is open, and what of it is not. */
  private *classMembers(scope: Scope): Generator<[name: string, fn: CatalogFunction]> {
    const nominal = this.input.declarations.nominal(scope.context);
    if (nominal?.kind !== "class" || nominal.node.access !== "open") {
      yield* this.members(scope);
      return;
    }
    const own = this.open.get(scope.context) ?? { closed: {}, final: [] };
    this.open.set(scope.context, own);
    for (const node of scope.members) {
      if (node._kind === "constructor_decl") continue;
      for (const n of [node, ...(node.accessors ?? [])]) {
        if (isPublic(n) && n.access !== "open" && n.override)
          for (const d of this.descriptorsAbove(n)) if (!own.final.includes(d)) own.final.push(d);
      }
    }
    const before = this.skipped.length;
    yield* this.members(scope);
    for (const { name, reason, override } of this.skipped.slice(before)) {
      const [member] = name
        .slice(scope.context.length + 1)
        .split("(");
      if (!override && member && !name.startsWith("\\") && !member.endsWith("="))
        own.closed[member] ??= reason;
    }
  }

  /** The descriptors of everything that an override overrides. */
  private descriptorsAbove(node: DeclNode): string[] {
    return (node.override ?? []).flatMap((usr) => {
      const symbol = symbolOf({ ...node, usr });
      return [
        ...(symbol ? [`${symbol}Tq`] : []),
        ...this.descriptorsAbove({ ...node, usr, override: this.overridden.get(usr) }),
      ];
    });
  }

  /** What a function calls its own generic parameters. */
  private ownNames(
    fn: FunctionSymbol,
    { module, node, owner }: Declared,
    count: number,
  ): (string | null)[] {
    const named = this.input.names.own(module, owner._kind === "subscript_decl" ? owner : node);
    return Array.from(
      { length: count },
      (_, i) => named[i]?.name ?? (isClient(fn) ? unnamed(i) : null),
    );
  }

  /** What `fn` is passed after its arguments. `own`: the names of its own
   *  generic parameters. */
  private hidden(
    fn: FunctionSymbol,
    signature: Signature,
    own: readonly (string | null)[],
  ): readonly HiddenArgument[] {
    if (signature.generics.length === 0) return [];
    if (fn.requirement)
      return witnessArguments(
        signature,
        (p) =>
          this.input.declarations.nominal(p) !== undefined && !this.input.declarations.isMarker(p),
      );
    const type = this.input.defined.get(fn.body ?? fn.symbol);
    const passed = isClient(fn) ? this.input.client.passed(fn.symbol) : type && hiddenNames(type);
    if (!passed) throw new UnsupportedType("the compiler does not say what it takes");
    const names = [
      ...this.input.names
        .depths(fn.context)
        .map((d) => d.map((g) => g.name)),
      ...(own.length > 0 ? [own] : []),
    ];
    const called = this.input.names.swiftName(
      fn.context,
      this.context(fn.context).kind === "protocol",
    );
    return hiddenArguments(
      { ...signature, names, context: called.slice(called.indexOf(".") + 1) },
      passed,
    );
  }

  /** The signature of a function that only a symbol describes: that of its
   *  type, and what the symbol adds. */
  private signature(owner: Signature, fn: FunctionSymbol, generics: number): Signature {
    const all = new Map(
      [
        ...owner.requirements,
        ...fn.requirements.filter(
          (r) => r.k !== "conforms" || !this.input.declarations.isMarker(r.protocol),
        ),
      ].map((r) => [requirementKey(r), r]),
    );
    const isFixed = (t: SwiftType): boolean =>
      [...all.values()].some(
        (r) =>
          r.k === "same" &&
          r.to.k !== "param" &&
          r.to.k !== "member" &&
          typeKey(r.type) === typeKey(t),
      );
    return {
      // One that only adds requirements to its type's parameters counts those again.
      generics: fn.generics > 0 && generics > 0 ? [...owner.generics, generics] : owner.generics,
      requirements: [...all.values()]
        .filter((r) => (r.k !== "conforms" && r.k !== "superclass") || !isFixed(r.type))
        .sort(compareRequirements),
    };
  }

  /** Mark every nominal in a signature that is passed by address, and every
   *  open type that is not. */
  private lowered(type: SwiftType, classBound: ClassBound): SwiftType {
    const byAddress = (t: SwiftType): boolean => this.input.passing.byAddress(t, classBound);
    const each = (t: SwiftType): SwiftType => {
      switch (t.k) {
        case "nominal":
          return {
            ...t,
            ...(t.args ? { args: t.args.map(each) } : {}),
            ...(byAddress(t) ? { byAddress: true as const } : {}),
          };
        case "param":
        case "member":
          return byAddress(t) ? t : { ...t, direct: true as const };
        case "existential":
          return byAddress(t)
            ? t
            : {
                ...t,
                ...(t.superclass ? { superclass: each(t.superclass) } : {}),
                direct: true as const,
              };
        case "function":
          return {
            ...t,
            params: t.params.map(each),
            result: each(t.result),
            ...(t.thrown ? { thrown: each(t.thrown) } : {}),
          };
        case "tuple":
          return { ...t, elements: t.elements.map(each) };
        case "metatype":
        case "inout":
          return { ...t, of: each(t.of) };
        default:
          return t;
      }
    };
    return each(type);
  }

  private recordPath(scope: Scope, node: DeclNode): void {
    const name = nameOf(node)!;
    const available = this.input.declarations.availability(scope, node);
    try {
      const { default: _, ...fn } = {
        default: null,
        ...this.entry(this.input.client.path(scope.module, node)),
      };
      const own = this.paths.get(fn.context) ?? new Map<string, CatalogFunction[]>();
      this.paths.set(fn.context, own);
      const all = own.get(name) ?? [];
      own.set(name, all);
      // A re-exported declaration appears once per module.
      if (!all.some((f) => f.symbol === fn.symbol))
        all.push({
          ...fn,
          ...(available.deprecated ? { deprecated: true as const } : {}),
          ...introducedAt(newer(available.introduced, fn.introduced)),
        });
    } catch (e) {
      if (!(e instanceof UnsupportedType)) throw e;
      this.skipped.push({ name: `\\${scope.context}.${name}`, reason: e.message });
    }
  }

  /** What gives `\.self`, of any type. */
  selfPath(): CatalogFunction | null {
    const fn = this.input.client.self();
    return fn && this.entry(fn, undefined, ["T"]);
  }

  private withDefault(
    module: string,
    node: DeclNode,
    parameter: ParameterNode,
    index: number,
  ): Pick<CatalogParam, "default" | "noDefault"> {
    const { expression } = parameter;
    if (!expression) return {};
    const literal = literalValue(expression);
    if (literal !== undefined) return { default: { k: "literal", value: literal } };
    try {
      const { function: fn, generics } = this.input.client.default(module, node, index);
      const names = this.input.names.own(module, node);
      if (!this.defaults.has(fn.symbol))
        this.defaults.set(
          fn.symbol,
          this.entry(
            fn,
            undefined,
            generics.map((i) => names[i]?.name ?? unnamed(i)),
          ),
        );
      return { default: { k: "call", symbol: fn.symbol, generics } };
    } catch (e) {
      if (!(e instanceof UnsupportedType)) throw e;
      return { noDefault: e.message };
    }
  }

  private selfPassing(
    fn: FunctionSymbol,
    kind: NominalKind,
    mutating: boolean,
    classBound: ClassBound,
    requirements: readonly Requirement[],
  ): Pick<CatalogFunction, "self"> {
    if (!fn.context.includes(".")) return {};
    if (fn.isStatic) return kind === "protocol" || kind === "class" ? { self: "metatype" } : {};
    if (kind === "class") return { self: "reference" };
    if (kind === "protocol" && !mutating && classBound(SELF)) return { self: "reference" };
    // `where Self == KeyPath<Root, Value>`: it is passed as that type is.
    const fixed = requirements.find(
      (r) => r.k === "same" && typeKey(r.type) === typeKey(SELF) && r.to.k === "nominal",
    );
    if (kind === "protocol" && !mutating && fixed?.k === "same" && fixed.to.k === "nominal") {
      if (this.input.declarations.nominal(fixed.to.name)?.kind === "class")
        return { self: "reference" };
      return { self: this.input.passing.byAddress(fixed.to, classBound) ? "address" : "value" };
    }
    if (kind === "protocol" || mutating) return { self: "address" };
    return {
      self: this.input.passing.byAddress(this.selfType(fn.context), classBound)
        ? "address"
        : "value",
    };
  }

  /** The generic signature a member of `name` starts from. */
  private context(name: string): Signature & { readonly kind: NominalKind } {
    // A global function's context is its module.
    if (!name.includes(".")) return { kind: "struct", generics: [], requirements: [] };
    const { declarations } = this.input;
    const found = declarations.nominal(name);
    if (!found) {
      const kind = declarations.importedKind(name);
      if (kind === undefined) throw new UnsupportedType(`${name} not declared`);
      return { kind: kind === "foreign" ? "class" : kind, generics: [], requirements: [] };
    }
    const signature = found.node.generic_signature;
    if (declarations.countsElements(found))
      throw new UnsupportedType("a number as a generic parameter");
    return {
      kind: found.kind,
      generics: declarations.depths(signature),
      requirements: declarations.requirements(signature?.generic_reqs),
    };
  }

  /** Name the protocol each associated type belongs to, where a symbol leaves
   *  it out. */
  private qualified(type: SwiftType, requirements: readonly Requirement[]): SwiftType {
    const visit = (t: SwiftType): SwiftType => {
      switch (t.k) {
        case "nominal":
          return t.args ? { ...t, args: t.args.map(visit) } : t;
        case "function":
          return {
            ...t,
            params: t.params.map(visit),
            result: visit(t.result),
            ...(t.thrown ? { thrown: visit(t.thrown) } : {}),
          };
        case "tuple":
          return { ...t, elements: t.elements.map(visit) };
        case "metatype":
        case "inout":
          return { ...t, of: visit(t.of) };
        case "existential":
          return t.superclass ? { ...t, superclass: visit(t.superclass) } : t;
        case "member": {
          const base = visit(t.base);
          if (t.protocol) return { ...t, base };
          const key = typeKey(t.base);
          const protocol = this.input.declarations.declaring(
            t.name,
            requirements.flatMap((r) =>
              r.k === "conforms" && typeKey(r.type) === key ? [r.protocol] : [],
            ),
          );
          return protocol ? { ...t, base, protocol } : { ...t, base };
        }
        default:
          return t;
      }
    };
    return visit(type);
  }

  /** Every protocol each of `names` refines, for ranking overloads. */
  refinements(names: Iterable<string>): Record<string, string[]> {
    const { declarations } = this.input;
    const known = [...new Set(names)]
      .filter((n) => declarations.nominal(n)?.kind === "protocol")
      .sort();
    return Object.fromEntries(
      known.flatMap((n) => {
        const above = known.filter((m) => m !== n && declarations.inherits(n, m));
        return above.length > 0 ? [[n, above]] : [];
      }),
    );
  }

  /** The protocols whose values each result builder takes, those that its own
   *  module has it take first. A value can conform to several, and Swift has no
   *  order among them. */
  buildersOf(protocols: ReadonlySet<string>): Record<string, readonly string[]> {
    const out: Record<string, Set<string>> = {};
    const inOrder = [...this.builders].sort(
      (a, b) => Number(b.isOwn) - Number(a.isOwn) || (a.protocol < b.protocol ? -1 : 1),
    );
    for (const { builder, protocol } of inOrder)
      if (protocols.has(protocol)) (out[builder] ??= new Set()).add(protocol);
    return Object.fromEntries(
      Object.entries(out)
        .map(([k, v]) => [k, [...v]]),
    );
  }

  /** The result builder among a parameter's attributes. */
  private builderOf(attributes: readonly AttributeNode[]): (SwiftType & { k: "nominal" }) | null {
    for (const a of attributes) {
      if (a._kind !== "custom_attr" || a.type === undefined) continue;
      const type = this.input.declarations.type(a.type);
      const found = type.k === "nominal" ? this.input.declarations.nominal(type.name) : undefined;
      if (type.k === "nominal" && found && attribute(found.node, "result_builder_attr"))
        return type;
    }
    return null;
  }

  /** What a builder with arguments of its own says of what a closure returns. */
  private learned(
    type: SwiftType,
    builder: (SwiftType & { k: "nominal" }) | null,
  ): (Requirement & { k: "same" })[] {
    if (type.k !== "function" || type.result.k !== "param" || !builder?.args) return [];
    const { result } = type;
    return (
      this.builderFacts(builder.name)
        .map(({ index, name, protocol }) => ({
          k: "same",
          type: builder.args![index]!,
          to: { k: "member", base: result, name, protocol },
        }))
    );
  }

  /** Which associated type of its content each of a builder's own parameters
   *  is: what its functions of one value require. */
  private builderFacts(name: string): readonly BuilderFact[] {
    const known = this.facts.get(name);
    if (known) return known;
    const { declarations } = this.input;
    const facts: BuilderFact[] = [];
    for (const m of declarations.nominal(name)!.node.members ?? []) {
      if (
        !["buildExpression", "buildBlock"].includes(nameOf(m) ?? "") ||
        m.params?.params?.length !== 1 ||
        attribute(m, "disfavored_overload_attr")
      )
        continue;
      for (const r of declarations.requirements(m.generic_signature?.generic_reqs)) {
        if (r.k !== "same") continue;
        const [own, of] = r.type.k === "param" ? [r.type, r.to] : [r.to, r.type];
        if (
          own.k !== "param" ||
          own.depth !== 0 ||
          of.k !== "member" ||
          !of.protocol ||
          facts.some((f) => f.index === own.index)
        )
          continue;
        facts.push({ index: own.index, name: of.name, protocol: of.protocol });
      }
    }
    this.facts.set(name, facts);
    return facts;
  }

  private readonly facts = new Map<string, readonly BuilderFact[]>();

  /** What the builders that take a protocol's values make of none, where that
   *  is a type. Not all of those conform to the protocol. */
  empties(): (readonly [protocol: string, type: string])[] {
    return this.builders.flatMap(({ builder, protocol }) => {
      const empty = this.emptyOf.get(builder);
      return empty === undefined ? [] : [[protocol, empty] as const];
    });
  }

  /** What is needed of a declaration but its symbol says nothing of. */
  private declared(node: DeclNode, scope: Scope, owner = node): Declared {
    const { declarations } = this.input;
    // A property's own is on each of its accessors, whichever it has.
    const signature = node.generic_signature ?? node.accessors?.[0]?.generic_signature;
    return {
      module: scope.module,
      node,
      owner,
      params:
        node._kind === "accessor_decl" && owner._kind !== "subscript_decl"
          ? []
          : (node.params?.params ?? []),
      available: declarations.availability(scope, owner, ...(owner === node ? [] : [node])),
      signature: signature
        ? {
            generics: declarations.depths(signature),
            requirements: declarations.requirements(signature.generic_reqs),
          }
        : { generics: [], requirements: [] },
    };
  }

  /** Every overload that `scope` declares. */
  functions(scope: Scope): Generator<[name: string, fn: CatalogFunction]> {
    return this.classMembers(scope);
  }

  private *members(scope: Scope): Generator<[name: string, fn: CatalogFunction]> {
    for (const node of scope.members) {
      if (node._kind === "var_decl") yield* this.property(scope, node);
      if (node._kind === "subscript_decl") yield* this.subscript(scope, node);
      const other = NOT_CALLED[node._kind];
      if (
        other &&
        isPublic(node) &&
        !this.input.declarations.availability(scope, node).unavailable
      ) {
        this.skipped.push({
          name: `${scope.context}.${nameOf(node)}(${labelsOf(node)
            .map((l) => `${l || "_"}:`)
            .join("")})`,
          reason: other,
        });
      }
      if (node._kind !== "func_decl" && node._kind !== "constructor_decl") continue;
      if (node.access !== "public" && node.access !== "open" && node.access !== "internal")
        continue;
      const name = nameOf(node)!;
      const title = `${scope.context}.${name}(${labelsOf(node)
        .map((l) => `${l || "_"}:`)
        .join("")})`;
      const skip = (reason: string, override?: Overrides): void => {
        if (isPublic(node)) this.skipped.push({ name: title, reason, override });
      };
      if (this.input.declarations.availability(scope, node).unavailable) continue;
      if (isOperator(name)) {
        skip("an operator");
        continue;
      }
      try {
        const declared = this.declared(node, scope);
        this.recordBlock(scope, node, declared);
        const fn = this.described(this.entry(this.callable(node, node, scope), declared), node);
        yield [name, isPublic(node) ? fn : { ...fn, internal: true }];
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
        skip(e.message, e instanceof Overrides ? e : undefined);
      }
    }
  }

  /** Reading a property is calling its getter, and assigning it its setter. */
  private *property(scope: Scope, node: DeclNode): Generator<[name: string, fn: CatalogFunction]> {
    if (!isPublic(node)) return;
    const name = nameOf(node)!;
    if (scope.nominal === null && !scope.isExtension) {
      this.skipped.push({ name: `${scope.context}.${name}`, reason: "a global variable" });
      return;
    }
    const getter = node.accessors?.find((a) => a.get);
    const setter = setterOf(node);
    if (this.input.declarations.availability(scope, node, ...(getter ? [getter] : [])).unavailable)
      return;
    if (!node.static) this.recordPath(scope, node);
    try {
      const declared = this.declared(getter ?? node, scope, node);
      const fn = this.described(
        this.entry(this.callable(getter ?? node, node, scope), declared),
        node,
      );
      yield [name, fn];
    } catch (e) {
      if (!(e instanceof UnsupportedType)) throw e;
      this.skipped.push({
        name: `${scope.context}.${name}`,
        reason: e.message,
        override: e instanceof Overrides ? e : undefined,
      });
    }
    if (!setter) return;
    try {
      const fn = this.callable(setter, node, scope);
      yield [`${name}=`, this.entry(fn, this.declared(setter, scope, node))];
    } catch (e) {
      if (!(e instanceof UnsupportedType)) throw e;
      this.skipped.push({
        name: `${scope.context}.${name}=`,
        reason: e.message,
        override: e instanceof Overrides ? e : undefined,
      });
    }
  }

  /** Two functions, `subscript(…)` and `setSubscript(…, value)`. */
  private *subscript(scope: Scope, node: DeclNode): Generator<[name: string, fn: CatalogFunction]> {
    if (!isPublic(node)) return;
    const getter = node.accessors?.find((a) => a.get);
    if (this.input.declarations.availability(scope, node, ...(getter ? [getter] : [])).unavailable)
      return;
    const setter = setterOf(node);
    for (const [name, accessor] of [
      [SUBSCRIPT.getter, getter ?? node],
      ...(setter ? [[SUBSCRIPT.setter, setter] as const] : []),
    ] as const) {
      try {
        yield [
          name,
          this.described(
            this.entry(this.callable(accessor, node, scope), this.declared(accessor, scope, node)),
            { ...node, result: node.element },
          ),
        ];
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
        this.skipped.push({
          name: `${scope.context}.${name}(${labelsOf(node)
            .map((l) => `${l || "_"}:`)
            .join("")})`,
          reason: e.message,
          override: e instanceof Overrides ? e : undefined,
        });
      }
    }
  }

  /** A builder's `buildBlock` for several values is `Wrapper((a, b))`, compiled
   *  into its callers; remember the wrapper for the values' protocol. */
  private recordBlock(scope: Scope, node: DeclNode, { signature }: Declared): void {
    if (nameOf(node) !== "buildBlock") return;
    const { declarations } = this.input;
    const { context } = scope;
    if ((node.params?.params ?? []).length === 0) {
      const type = declarations.typeName(node.result!);
      if (type !== null) this.emptyOf.set(context, type);
      return;
    }
    const own = signature.generics.length - 1;
    const protocols = new Set(
      signature.requirements.flatMap((r) =>
        r.k === "conforms" && r.type.k === "param" && r.type.depth === own ? [r.protocol] : [],
      ),
    );
    const made = madeBy(node.body);
    if (!node.body || protocols.size !== 1) return;
    const protocol = [...protocols][0]!;
    const type = made?.type === undefined ? null : declarations.typeName(made.type);
    const [argument] = made?.args?.args ?? [];
    // Of the values as they are, not of something of each.
    const isTuple =
      argument?.expr._kind === "tuple_expr" &&
      made!.args!.args!.length === 1 &&
      isOfParameters(argument.expr);
    if (type !== null && isTuple && argument.label === undefined)
      this.blocks.set(protocol, { k: "tuple", type });
    else if (type !== null && isTuple) {
      const found = declarations.nominal(type);
      if (!found || declarations.stored(found).length !== 1) return;
      this.blocks.set(protocol, { k: "pack", type });
    } else if (node.params!.params!.length > 1) {
      if (!this.blocks.has(protocol)) this.blocks.set(protocol, { k: "builder", type: context });
    } else return;
    this.builders.push({
      builder: context,
      protocol,
      isOwn: declarations.nominal(context)?.module === scope.module,
    });
  }

  /** A type applied to its own parameters. */
  private selfType(context: string): SwiftType {
    const args = this.context(context)
      .generics.flatMap((count, depth) =>
        Array.from({ length: count }, (_, index): SwiftType => ({ k: "param", depth, index })),
      );
    return { k: "nominal", name: context, ...(args.length > 0 ? { args } : {}) };
  }
}

/** Why an override has nothing of its own to call: what it overrides leads to it. */
class Overrides extends UnsupportedType {
  constructor(
    readonly symbol: string,
    readonly of: readonly string[],
  ) {
    super("it overrides what cannot be called");
  }
}

interface BuilderFact {
  readonly index: number;
  readonly name: string;
  readonly protocol: string;
}

interface Call extends ExprNode {
  readonly args?: {
    readonly args?: readonly { readonly label?: string; readonly expr: ExprNode }[];
  };
}

/** The call whose value a body returns, if that is all the body does. */
function madeBy(body: ExprNode | undefined): Call | null {
  const statements = body?.elements as readonly ExprNode[] | undefined;
  if (statements?.length !== 1) return null;
  let value = statements[0]!;
  while (value._kind !== "call_expr") {
    const inner = (
      value._kind === "return_stmt" ? value.result : value.implicit ? value.sub_expr : undefined
    ) as ExprNode | undefined;
    if (!inner) return null;
    value = inner;
  }
  return value;
}

/** Whether a tuple is of parameters, `(a, b)` or `(repeat each content)`. */
function isOfParameters(tuple: ExprNode): boolean {
  return (tuple.elements as readonly ExprNode[]).every((e) => {
    const pattern = e._kind === "pack_expansion_expr" ? (e.pattern_expr as ExprNode) : e;
    return (
      (pattern._kind === "pack_element_expr" ? (pattern.pack_ref_expr as ExprNode) : pattern)
        ._kind === "declref_expr"
    );
  });
}

export const nameOf = (node: DeclNode): string | undefined =>
  node.name?.base_name.name ?? node.name?.base_name.special;
const labelsOf = (node: DeclNode): readonly string[] => node.name?.args ?? [];

const introducedAt = (introduced: string | undefined): Pick<CatalogFunction, "introduced"> =>
  introduced === undefined ? {} : { introduced };

function newer(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return a.localeCompare(b, "en", { numeric: true }) >= 0 ? a : b;
}

/** `type` with what it says is `some P` made `some`. */
function replaced(type: SwiftType, some: SwiftType): SwiftType {
  if (type.k === "opaque") return some;
  return type.k === "nominal" && type.args
    ? { ...type, args: type.args.map((a) => replaced(a, some)) }
    : type;
}

function requirementKey(r: Requirement): string {
  if (r.k === "conforms") return `${typeKey(r.type)}:${r.protocol}`;
  if (r.k === "superclass") return `${typeKey(r.type)}<${typeKey(r.to)}`;
  return r.k === "same" ? `${typeKey(r.type)}==${typeKey(r.to)}` : `${typeKey(r.type)}:class`;
}

/** `Requirement::compare` (lib/AST/Requirement.cpp:238). */
export function compareRequirements(a: Requirement, b: Requirement): number {
  const byType = compareSubjects(a.type, b.type);
  if (byType !== 0) return byType;
  const order = { superclass: 0, layout: 1, conforms: 2, same: 3 };
  if (a.k !== "conforms" || b.k !== "conforms") return order[a.k] - order[b.k];
  const key = (name: string): string => {
    const dot = name.indexOf(".");
    return `${name.slice(0, dot)}\0${name.slice(dot + 1)}`;
  };
  return compareText(key(a.protocol), key(b.protocol));
}

// ── The catalog a framework ships ───────────────────────────────

/** Where the runtime finds a type or protocol descriptor. */
export interface DescriptorEntry {
  /** A framework, or `+Name` for the library `libswiftName`. */
  readonly library: string;
  readonly symbol: string;
  readonly kind: "struct" | "enum" | "class" | "protocol";
}

/** A function of a client library that gives a type. */
export interface EmittedType {
  readonly client: string;
  readonly symbol: string;
  /** The macOS version it needs. */
  readonly introduced?: string;
}

export interface FunctionCatalog {
  /** The frameworks whose functions these are. */
  readonly frameworks: readonly string[];
  /** By qualified name, as symbols spell it. */
  readonly descriptors: Readonly<Record<string, DescriptorEntry>>;
  /** Overloads by type or protocol, then name. */
  readonly functions: Readonly<
    Record<string, Readonly<Record<string, readonly CatalogFunction[]>>>
  >;
  /** What gives the defaults that are not literals, by symbol. */
  readonly defaults: Readonly<Record<string, CatalogFunction>>;
  /** What gives the key path of each property, by type or protocol, then name. */
  readonly paths: Readonly<Record<string, Readonly<Record<string, readonly CatalogFunction[]>>>>;
  /** What gives `\.self` of a type it is passed. */
  readonly selfPath: CatalogFunction | null;
  /** What each type imported from C or Objective-C is. */
  readonly imported: Readonly<Record<string, ImportedKind>>;
  /** What each of those that is an enum or option set holds. */
  readonly raws: Readonly<Record<string, ImportedRaw>>;
  /** What describes each of those that is not a class or protocol, where no
   *  library that is loaded does. */
  readonly emitted: Readonly<Record<string, EmittedType>>;
  /** What a result builder makes of several values, by their protocol. */
  readonly blocks: Readonly<Record<string, Block>>;
  /** The protocols whose values each result builder takes. */
  readonly builders: Readonly<Record<string, readonly string[]>>;
  /** The enum cases that have default values: what they carry, by enum. */
  readonly cases: Readonly<Record<string, Readonly<Record<string, readonly CatalogParam[]>>>>;
  /** The macOS version that an enum's case needs, where it says one. */
  readonly caseVersions: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** The type each builder's content is when there is none, by protocol. */
  readonly empties: Readonly<Record<string, string>>;
  /** The protocols each protocol refines. */
  readonly refines: Readonly<Record<string, readonly string[]>>;
  /** The protocols with static members that each generic type conforms to. Of
   *  other types, and of a generic one with its arguments, the runtime knows. */
  readonly conforming: Readonly<Record<string, readonly string[]>>;
  /** The classes that others can extend. */
  readonly open: Readonly<Record<string, OpenClass>>;
}

const KINDS: Readonly<Record<string, DescriptorEntry["kind"]>> = {
  Structure: "struct",
  Enum: "enum",
  Class: "class",
  Protocol: "protocol",
};

/** Every type and protocol descriptor a library exports. */
export function exportedDescriptors(
  library: string,
  symbols: readonly string[],
): Map<string, DescriptorEntry> {
  const out = new Map<string, DescriptorEntry>();
  const wanted = symbols.filter((s) => s.endsWith("Mn") || s.endsWith("Mp"));
  demangleTrees(wanted).forEach((tree, i) => {
    const node = tree.children[0]!;
    if (node.kind !== "NominalTypeDescriptor" && node.kind !== "ProtocolDescriptor") return;
    let nominal = node.children[0]!;
    while (nominal.kind === "Type") nominal = nominal.children[0]!;
    const kind = KINDS[nominal.kind];
    if (kind) out.set(nominalName(nominal), { library, symbol: wanted[i]!, kind });
  });
  return out;
}

/** Types and protocols a function's call needs descriptors for. */
export function* namesIn(value: CatalogFunction): Generator<string> {
  for (const p of value.params) yield* namesOf(p.type);
  yield* namesOf(value.result);
  if (value.thrown) yield* namesOf(value.thrown);
  for (const r of value.requirements) {
    yield* namesOf(r.type);
    if (r.k === "conforms") yield r.protocol;
    if (r.k === "same" || r.k === "superclass") yield* namesOf(r.to);
  }
  for (const r of value.learned ?? []) {
    yield* namesOf(r.type);
    yield* namesOf(r.to);
    if (r.to.k === "member" && r.to.protocol) yield r.to.protocol;
  }
}

/** What the runtime converts TypeScript's own values to and from. */
export const BRIDGED_TYPES = [
  ...[
    "Bool",
    "Double",
    "Float",
    "Int",
    "Int8",
    "Int16",
    "Int32",
    "Int64",
    "UInt",
    "UInt8",
    "UInt16",
    "UInt32",
    "UInt64",
    "String",
    "Optional",
    "Array",
    "OptionSet",
  ].map((n) => `Swift.${n}`),
  ...["Character", "Set", "Never"].map((n) => `Swift.${n}`),
  "CoreGraphics.CGFloat",
  "SwiftUI.View",
  "SwiftUI.AnyView",
  "SwiftUI.EmptyView",
  "SwiftUI.Binding",
  "SwiftUI.LocalizedStringKey",
] as const;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `compareDependentTypes` (lib/AST/GenericSignature.cpp:842). */
function compareSubjects(a: SwiftType, b: SwiftType): number {
  if (a.k === "param" && b.k === "param") return a.depth - b.depth || a.index - b.index;
  if (a.k === "param" || b.k === "param") return a.k === "param" ? -1 : 1;
  if (a.k !== "member" || b.k !== "member") throw new UnsupportedType(`a requirement on ${a.k}`);
  return compareSubjects(a.base, b.base) || compareText(a.name, b.name);
}
