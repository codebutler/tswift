/**
 * Swift for what an interface gives only as source.
 *
 * A function marked `@_alwaysEmitIntoClient` is compiled into whoever calls
 * it, and so is a default argument: neither has a symbol. The library built
 * from this has one function for each, which calls Apple's by name, so the
 * compiler puts Apple's own source there. Nothing here says what it does. A key
 * path is made by the compiler too, so there is a function for each property.
 * So is all that Swift knows of a C type, and there is one for each of those.
 *
 * Everything is written from the compiler's own tree of the interface. The one
 * thing copied from its text is what a default is.
 *
 * Each function is on a line of its own. That is how one the compiler refuses
 * is found and left out, and how a symbol is matched to its declaration.
 */
import {
  type DeclNode,
  type ExprNode,
  type ParameterNode,
  type SignatureNode,
  type SourceTree,
} from "./compiler-tree";
import {
  attribute,
  isLent,
  isPublic,
  isSource,
  setterOf,
  type Declarations,
  type Scope,
} from "./declarations";
import { GenericNames, unnamed as unnamedParameter } from "./generic-names";
import {
  effects,
  genericsIn,
  isAutoclosure,
  isVoid,
  parameterSource,
  requirement,
  requirementsOf,
  resultOf,
  specifiers,
  typeSource,
  unspecified,
  unwrapped,
  type GenericName,
  type Requirement,
  type TypeWriter,
} from "./swift-source";
import { parametersFromTree, UnsupportedType, type TreeNode } from "./swift-type";
import type { ImportedNames } from "./imported-names";

export interface ClientLine {
  /** Ways to write it, the first that compiles being the one to use. */
  readonly ways: readonly string[];
  /** The USR of what it calls, or null if it gives a default, a key path or a type. */
  readonly calls: string | null;
  /** The macOS version its declaration says it needs. */
  readonly introduced?: string;
}

export interface Unwritten {
  readonly of: string;
  readonly use: "call" | "default" | "path";
  readonly parameter?: number;
  readonly reason: string;
}

export interface Default {
  readonly of: string;
  readonly parameter: number;
  readonly value: string;
  readonly wrapper: number;
  /** Which of the generic parameters of the function it is a default of each
   *  way to write it has too. */
  readonly generics: readonly (readonly number[])[];
}

export interface ClientSource {
  /** `lines[n]` declares `bs<n>`. */
  readonly lines: readonly ClientLine[];
  /** Which one gives the default of a parameter of `of`, a USR, and what the
   *  interface says that default is. A default that is a literal has none. */
  readonly defaults: readonly Default[];
  /** Which one gives the key path of a property, `of` being its USR. */
  readonly paths: readonly { readonly of: string; readonly wrapper: number }[];
  /** Which one gives a type of C's, `of` being its name in symbols. */
  readonly types: readonly { readonly of: string; readonly wrapper: number }[];
  /** What cannot even be written, and why. */
  readonly refused: readonly Unwritten[];
  readonly imports: readonly string[];
}

/** Every value has a `self`, which no interface declares. */
export const SELF_PATH = "self";

export type Literal = string | number | boolean | null;

/** The literal an expression is, or undefined for any other. */
export function literalValue(e: ExprNode): Literal | undefined {
  switch (e._kind) {
    case "nil_literal_expr":
      return null;
    case "boolean_literal_expr":
      return e.value === "true" || e.value === true;
    case "integer_literal_expr":
    case "float_literal_expr": {
      const text = String(e.value).replaceAll("_", "");
      return e.negative ? -Number(text) : Number(text);
    }
    case "string_literal_expr":
      return typeof e.value === "string" ? e.value : undefined;
    default:
      return undefined;
  }
}

const QUOTE = '"'.charCodeAt(0);
const BACKSLASH = "\\".charCodeAt(0);
const BACKTICK = "`".charCodeAt(0);
/** Whether a byte can be part of a name. Those past ASCII are all of letters. */
const inName = (byte: number | undefined): boolean =>
  byte !== undefined &&
  (byte >= 128 ||
    (byte >= 48 && byte <= 57) ||
    (byte >= 65 && byte <= 90) ||
    (byte >= 97 && byte <= 122) ||
    byte === 95);

/** Past the token that starts at `at`. The compiler says where the last one of
 *  an expression starts, not where it ends. */
function tokenEnd(source: Buffer, at: number): number {
  if (source[at] === BACKTICK) return source.indexOf(BACKTICK, at + 1) + 1;
  let end = at + 1;
  if (source[at] === QUOTE) {
    while (source[end] !== QUOTE) end += source[end] === BACKSLASH ? 2 : 1;
    return end + 1;
  }
  // `#file` starts with something else.
  if (inName(source[at]) || inName(source[at + 1])) while (inName(source[end])) end++;
  return end;
}

/** What an interface writes for an expression, on one line. */
export function expressionText(source: Buffer, { range }: ExprNode): string {
  if (!range) throw new Error("an expression that is nowhere");
  return (
    source
      .subarray(range.start, tokenEnd(source, range.end))
      .toString("utf8")
      .split("\n")
      .map((l) => l.trim())
      .join(" ")
  );
}

const words = (...parts: readonly string[]): string =>
  parts
    .filter((p) => p !== "")
    .join(" ");
const listed = (names: readonly GenericName[]): string =>
  names.length > 0
    ? `<${names.map((n) => (n.isPack ? `each ${n.name}` : n.name)).join(", ")}>`
    : "";
const clause = (where: readonly Requirement[]): string =>
  where.length > 0 ? `where ${where.map((r) => r.text).join(", ")}` : "";
/** For only what can be copied. */
const copyable = (where: readonly Requirement[]): readonly Requirement[] =>
  where.filter((r) => r.inverse === undefined);
const quoted = (name: string): string => `\`${name}\``;
/** The keywords that cannot be an argument's label. */
const NOT_LABELS = new Set(["inout", "var", "let"]);
const baseName = (node: DeclNode): string => node.name!.base_name.name ?? "init";
const isOperator = (name: string): boolean => !inName(Buffer.from(name)[0]);

const COPYABLE = "Swift.Copyable";
const INVERTIBLE = [COPYABLE, "Swift.Escapable"] as const;

/** What a member's function is an extension of. */
interface Context {
  /** `Module::Outer.Inner`. */
  readonly path: string;
  /** Generic parameters by depth. */
  readonly generics: readonly (readonly GenericName[])[];
  /** The type with its parameters, `Module::Outer<T>.Inner`. */
  readonly applied: string;
  readonly isProtocol: boolean;
  /** What an extension has to say to have the function in it. */
  readonly requires: readonly Requirement[];
  /** That, and what the type does. */
  readonly all: readonly Requirement[];
}

/** A function, an initializer or a property as its declaration says it is. */
interface Header {
  readonly generics: readonly GenericName[];
  /** The depth of those. */
  readonly depth: number;
  readonly params: readonly {
    readonly label: string;
    readonly type: TreeNode;
    readonly node: ParameterNode;
  }[];
  readonly effects: string;
  /** What it requires that its context does not. */
  readonly requires: readonly Requirement[];
  readonly writer: TypeWriter;
}

export class ClientLibrarySource {
  private constructor(
    private readonly declarations: Declarations,
    private readonly names: GenericNames,
    private readonly imported: ImportedNames,
    private readonly own: Pick<ImportedNames, "some" | "primary">,
  ) {}

  /** `imported` has what the modules import, and `own` what the modules themselves declare. */
  static async read(
    declarations: Declarations,
    imported: ImportedNames,
    own: Pick<ImportedNames, "some" | "primary">,
  ): Promise<ClientLibrarySource> {
    return new ClientLibrarySource(
      declarations,
      await GenericNames.read(declarations, imported),
      imported,
      own,
    );
  }

  /** What Swift calls a type or protocol that the tree calls `name`. */
  private name(name: string, isProtocol = false): string {
    if (name.startsWith("__C."))
      return (
        this.names
          .swiftName(name, isProtocol)
          .replace(".", "::")
      );
    const parts = this.declarations
      .name(name)
      .split(".");
    const outer = this.declarations.nominal(
      parts
        .slice(0, 2)
        .join("."),
    );
    return `${outer?.module ?? parts[0]!}::${parts.slice(1).join(".")}`;
  }

  private writer(generics: TypeWriter["generics"]): TypeWriter {
    return {
      generics,
      name: (n, isProtocol) => this.name(n, isProtocol),
      primary: (n) => {
        const usr = this.declarations.nominal(n)?.node.usr;
        return (usr === undefined ? undefined : this.own.primary(usr)) ?? [];
      },
    };
  }

  /** What `member`, a declaration of `scope`, is in. */
  private context(scope: Pick<Scope, "context" | "chain">, member: DeclNode): Context | null {
    if (scope.chain.length === 0) return null;
    const nominal = this.declarations.nominal(scope.context);
    const parts = this.names.of(scope.context);
    const generics = parts.flatMap(({ own }) => (own.length > 0 ? [own] : []));
    const isProtocol =
      nominal?.kind === "protocol" || this.imported.kind(scope.context) === "protocol";
    const path = this.name(nominal?.name ?? scope.context, isProtocol);
    const writer = this.writer(generics);
    const signature = nominal?.node.generic_signature;
    const requires =
      scope.chain.at(-1)!._kind === "extension_decl"
        ? requirementsOf(extensionSignature(this.declarations.entities([member.usr!])[0]!), writer)
        : this.inverses(signature, writer);
    // An imported type can have a name of several parts, and no parameters.
    const [module, ...names] = path.split("::") as [string, string];
    const segments = names[0]!.split(".");
    const applied = segments
      .map((name, i) => {
        const own = parts[parts.length - segments.length + i]?.own ?? [];
        return own.length === 0 || isProtocol
          ? name
          : `${name}<${own.map((g) => (g.isPack ? `repeat each ${g.name}` : g.name)).join(", ")}>`;
      })
      .join(".");
    return {
      path,
      generics,
      applied: `${module}::${applied}`,
      isProtocol,
      requires,
      all: [...this.declared(signature, writer), ...requires],
    };
  }

  /** What a type requires of its own parameters. */
  private declared(signature: SignatureNode | undefined, w: TypeWriter): Requirement[] {
    const { declarations } = this;
    return (signature?.generic_reqs ?? []).flatMap((r) => {
      const about = declarations.tree(r.first_type);
      switch (r.kind) {
        case "conforms_to": {
          const protocol = declarations.protocol(r.protocol!);
          if (INVERTIBLE.some((p) => p === protocol)) return [];
          const bound = this.name(protocol, true);
          return [requirement(about, `: ${bound}`, w, { bound })];
        }
        case "subclass_of": {
          const bound = typeSource(declarations.tree(r.second_type!), w);
          return [requirement(about, `: ${bound}`, w, { bound })];
        }
        case "same_type":
          return [requirement(about, ` == ${typeSource(declarations.tree(r.second_type!), w)}`, w)];
        case "has_layout":
          return [requirement(about, `: ${r.layout!}`, w)];
        case "same_shape":
          return [];
      }
    });
  }

  /** `T: ~Copyable` for each parameter of a type that nothing says can be
   *  copied. An extension that does not say so is only for those that can. */
  private inverses(signature: SignatureNode | undefined, w: TypeWriter): Requirement[] {
    const { declarations } = this;
    const all = signature?.generic_reqs ?? [];
    return (signature?.generic_params ?? []).flatMap((mangled) => {
      const about = declarations.tree(mangled);
      const [[depth, index]] = [...genericsIn(about)] as [readonly [number, number]];
      if (w.generics[depth]?.[index]?.isPack) return [];
      const known = all.filter((r) => r.first_type === mangled || r.second_type === mangled);
      return INVERTIBLE.flatMap((inverse) =>
        known.some((r) => {
          if (r.kind !== "conforms_to") return r.kind !== "same_shape";
          const protocol = declarations.protocol(r.protocol!);
          return (
            protocol === inverse ||
            protocol.startsWith("__C.") ||
            declarations.inherits(protocol, inverse)
          );
        })
          ? []
          : [
              requirement(about, `: ~${this.name(inverse, true)}`, w, {
                inverse: inverse.slice("Swift.".length),
              }),
            ],
      );
    });
  }

  private header(node: DeclNode, module: string, context: Context | null): Header {
    const { declarations } = this;
    const outer = context?.generics ?? [];
    const depth = outer.length;
    const isValue = node._kind === "var_decl";
    const signature = isValue ? undefined : node.generic_signature;
    const named = isValue ? [] : this.names.own(module, node);
    const count = (signature?.generic_params ?? []).filter((g) =>
      [...genericsIn(declarations.tree(g))].some(([d]) => d === depth),
    ).length;
    // `_: some P` is a parameter too, without a name.
    const generics = Array.from(
      { length: Math.max(count, named.length) },
      (_, i): GenericName => named[i] ?? { name: unnamedParameter(i) },
    );
    const all = [...outer, ...(generics.length > 0 ? [generics] : [])];
    const plain = this.writer(all);
    const requires = requirementsOf(ownSignature(declarations.entities([node.usr!])[0]!), plain);
    const noncopyable = new Set(
      [...(context?.requires ?? []), ...requires].flatMap((r) =>
        r.inverse === "Copyable" ? [...genericsIn(r.about)].map(String) : [],
      ),
    );
    const writer: TypeWriter = {
      ...plain,
      opaque: (index) => this.opaque(node, index),
      isNoncopyable: (d, i) => noncopyable.has(String([d, i])),
    };
    const getter = getterOf(node);
    let type = unwrapped(declarations.tree(getter?.interface_type ?? node.interface_type!));
    // A member is a function of `self` first.
    if (context && (!isValue || getter)) type = unwrapped(resultOf(type));
    const isCalled = !isValue || getter !== undefined;
    const params = paramsOf(node);
    const types = isCalled && params ? parametersFromTree(type) : [];
    return {
      generics,
      depth,
      writer,
      requires,
      params: (params ?? []).map((p, i) => ({
        label: node._kind === "subscript_decl" ? node.name!.args![i]! : (p.apiName ?? ""),
        type: types[i]!,
        node: p,
      })),
      effects: isCalled ? effects(type, writer) : "",
    };
  }

  /** What `some P` a function returns, or a property is. */
  private opaque(node: DeclNode, index: number): string {
    const { declarations } = this;
    const declared = node.opaque_result_decl;
    const own = declared?.generic_params?.filter((g) => {
      const [first] = genericsIn(declarations.tree(g));
      return (
        first![0] ===
        Math.max(
          ...declared.generic_params!.map((p) => [...genericsIn(declarations.tree(p))][0]![0]),
        )
      );
    })[index];
    const protocols =
      own === undefined
        ? this.own.some(node.usr!)
        : declared!.reqs?.flatMap((r) =>
            r.kind === "conforms_to" && r.first_type === own ? [r.protocol!] : [],
          );
    if (!protocols) throw new UnsupportedType("some P, without saying what P is");
    const names = protocols
      .map((p) => declarations.protocol(p))
      .filter((p) => !INVERTIBLE.some((i) => i === p));
    return `some ${names.length > 0 ? names.map((p) => this.name(p, true)).join(" & ") : "Any"}`;
  }

  /** What one module's interface needs functions for. */
  source(module: string): ClientSource {
    const { declarations } = this;
    const tree = declarations
      .interfaces()
      .find(([name]) => name === module)![2];
    const made = new ModuleSource(module, tree);
    if (module === "Swift") made.selfPath();
    // All at once: a process for each would take minutes.
    declarations.entities(
      declarations.scopes
        .flatMap((s) => (s.module === module ? [...s.members, ...s.chain] : []))
        .flatMap((m) => m.usr ?? []),
    );
    for (const scope of declarations.scopes) {
      if (scope.module !== module) continue;
      const members = scope.members.filter(
        (m) =>
          m.usr !== undefined && isPublic(m) && !declarations.availability(scope, m).unavailable,
      );
      const isRequired = scope.nominal?.kind === "protocol";
      for (const node of members) {
        if (
          ![
            "func_decl",
            "constructor_decl",
            "var_decl",
            "subscript_decl",
            "enum_element_decl",
          ].includes(node._kind)
        )
          continue;
        const getter = getterOf(node);
        const isCalled =
          (isLent(node) && node.override === undefined) ||
          (!isRequired && (isSource(node) || (getter !== undefined && isSource(getter))));
        const defaults = isRequired
          ? []
          : (node.params?.params ?? []).flatMap((p, i) =>
              p.expression && literalValue(p.expression) === undefined ? [i] : [],
            );
        const isStored = node._kind === "var_decl" && !node.static && scope.chain.length > 0;
        if (!isCalled && !isStored && defaults.length === 0) continue;
        const attempt = (
          what: Pick<Unwritten, "use" | "parameter"> & { readonly of?: string },
          write: () => void,
        ): void => {
          try {
            write();
          } catch (e) {
            if (!(e instanceof UnsupportedType)) throw e;
            made.refused.push({ of: node.usr!, ...what, reason: e.message });
          }
        };
        const read = (): { context: Context | null; h: Header } => {
          const context = this.context(scope, node);
          return { context, h: this.header(node, module, context) };
        };
        const { introduced } = declarations.availability(scope, node);
        // Swift 6.4.4 crashes on a key path of a type with a parameter pack
        // (`IRGenModule::getAddrOfKeyPathPattern`).
        if (isStored) {
          attempt({ use: "path" }, () => {
            const { context, h } = read();
            if (h.effects === "" && !context!.generics.some((g) => g.some((p) => p.isPack)))
              made.path(node, context!, this.valueType(node, h), introduced);
          });
        }
        if (isCalled)
          attempt({ use: "call" }, () => {
            const { context, h } = read();
            made.call(node, context, h, this.result(node, h), introduced);
          });
        const setter = setterOf(node);
        if (setter && !isRequired && (isSource(node) || isSource(setter))) {
          attempt({ use: "call", of: setter.usr! }, () => {
            const { context, h } = read();
            made.set(node, setter, context, h, this.result(node, h), introduced);
          });
        }
        for (const i of defaults) {
          attempt({ use: "default", parameter: i }, () => {
            const { context, h } = read();
            const outer =
              scope.chain.length > 1 && !scope.isExtension
                ? this.context(
                    {
                      context: scope.context.slice(0, scope.context.lastIndexOf(".")),
                      chain: scope.chain.slice(0, -1),
                    },
                    scope.chain.at(-1)!,
                  )
                : null;
            made.defaults.push({
              of: node.usr!,
              parameter: i,
              ...this.defaultOf(made, node, i, context, outer, h, introduced),
            });
          });
        }
      }
    }
    for (const type of declarations.importedBy(module)) {
      const kind = this.imported.kind(type);
      if (kind === "struct" || kind === "enum" || kind === "foreign")
        made.type(type, this.name(type));
    }
    return made;
  }

  /** A property's type, or null for one that cannot be written. */
  private valueType(node: DeclNode, h: Header): string | null {
    try {
      return typeSource(this.declarations.tree(node.interface_type!), h.writer);
    } catch (e) {
      if (e instanceof UnsupportedType) return null;
      throw e;
    }
  }

  private result(node: DeclNode, h: Header): string {
    if (node._kind === "constructor_decl") return "";
    const type = declarationsResult(node);
    const tree = this.declarations.tree(type);
    return isVoid(tree) ? "" : typeSource(tree, h.writer);
  }

  /** A function that gives a parameter's default. */
  private defaultOf(
    made: ModuleSource,
    node: DeclNode,
    parameter: number,
    context: Context | null,
    outer: Context | null,
    h: Header,
    introduced: string | undefined,
  ): Pick<Default, "value" | "wrapper" | "generics"> {
    const { expression } = h.params[parameter]!.node;
    const value = expressionText(made.tree.source, expression!);
    const whole = unspecified(h.params[parameter]!.type);
    const tree = unspecified(isAutoclosure(whole) ? resultOf(whole) : whole);
    const type = typeSource(tree, h.writer);
    const said = this.mentions(expression!, made.tree.source, made.modules);
    const isOwn = ([depth]: readonly [number, number]): boolean =>
      depth === h.depth && h.generics.length > 0;
    const inType = [...genericsIn(tree)];
    const seen = new Set(
      [...inType, ...said.generics]
        .filter(isOwn)
        .map(([, index]) => index),
    );
    const used = h.generics
      .map((_, i) => i)
      .filter((i) => seen.has(i));
    const own = (indices: readonly number[]): GenericName[] => indices.map((i) => h.generics[i]!);
    const requires = h.requires.filter((r) =>
      [...genericsIn(r.node)].every((g) => !isOwn(g) || seen.has(g[1])),
    );
    const isFree = inType.length === 0 && said.isFree;
    const actor = isolation(node).filter(
      (a) => !a.startsWith("nonisolated") && a !== "@preconcurrency",
    );
    const way = (
      at: Context | null,
      generics: readonly number[],
      result: string,
      where: readonly Requirement[],
      told = false,
    ): DefaultWay => ({
      generics,
      write: (name) =>
        inside(
          at,
          at?.requires ?? [],
          words(
            ...actor,
            "public",
            at ? "static" : "",
            "func",
            `${name}${listed(own(generics))}(${
              told
                ? own(generics)
                    .map((g) => `_: ${g.name}.Type`)
                    .join(", ")
                : ""
            })`,
            `-> ${result}`,
            clause(where),
            `{ return ${value} }`,
          ),
        ),
    });
    const at = isFree ? null : context;
    const ways = [way(at, used, type, isFree ? [] : requires)];
    // The default can be what decides the parameter (SE-0347).
    const constraint = (depth: number, index: number): string | null => {
      if (context?.isProtocol && depth === 0) return null;
      const found = h.writer.generics[depth]?.[index];
      if (!found || found.isPack) return null;
      const names = [
        ...new Set(
          [...(context?.all ?? []), ...h.requires].flatMap(({ about, bound }) => {
            const inner = unwrapped(about);
            return bound !== undefined &&
              inner.kind === "DependentGenericParamType" &&
              inner.children[0]!.index === depth &&
              inner.children[1]!.index === index
              ? [bound]
              : [];
          }),
        ),
      ];
      return names.length > 1 ? `(some ${names.join(" & ")})` : `some ${names[0] ?? "Any"}`;
    };
    const unnamed = typeSource(tree, { ...h.writer, standIn: constraint });
    const without = (result: string, isNamed: boolean): void => {
      if (context && !isNamed && said.isFree) ways.push(way(null, [], result, []));
      ways.push(way(at, [], result, []));
    };
    if (unnamed !== type)
      without(
        unnamed,
        mentionsMember(tree) ||
          (context?.isProtocol === true && inType.some(([depth]) => depth === 0)),
      );
    // What a closure returns can only be left out together with its type.
    if ((unnamed !== type && value.startsWith("{")) || value.endsWith(".init"))
      without("some Any", false);
    if (outer) ways.push(way(outer, used, type, requires));
    if (h.generics.length > 0 && !isFree)
      ways.push(
        way(
          at,
          h.generics.map((_, i) => i),
          type,
          h.requires,
          true,
        ),
      );
    const different = [...new Map(ways.map((w) => [w.write(""), w])).values()];
    return {
      value,
      wrapper: made.add(
        null,
        introduced,
        different.map((w) => w.write),
      ),
      generics: different.map((w) => w.generics),
    };
  }

  /** The generic parameters that an expression names, and whether every other
   *  name in it means the same outside the type it is written in. */
  private mentions(
    expression: ExprNode,
    source: Buffer,
    modules: ReadonlySet<string>,
  ): { readonly generics: readonly (readonly [number, number])[]; readonly isFree: boolean } {
    const generics: (readonly [number, number])[] = [];
    let isFree = true;
    const word = (at: number): string =>
      source
        .subarray(at, tokenEnd(source, at))
        .toString("utf8");
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (typeof value !== "object" || value === null) return;
      const node = value as ExprNode;
      if (!node.implicit && node.range) {
        if (node._kind === "type_expr" && node.type) {
          const tree = this.declarations.tree(node.type);
          const found = [...genericsIn(tree)];
          generics.push(...found);
          if (found.length > 0 || !this.isGlobal(tree, word(node.range.start), modules))
            isFree = false;
        } else if (
          node._kind === "declref_expr" &&
          source[node.range.start - 1] !== ".".charCodeAt(0) &&
          inName(source[node.range.start]) &&
          !modules.has(word(node.range.start))
        )
          isFree = false;
      }
      Object.values(node)
        .forEach(visit);
    };
    visit(expression);
    return { generics, isFree };
  }

  /** Whether `word`, the start of a type's name, is its module or the name of
   *  a type that is in no other. */
  private isGlobal(tree: TreeNode, word: string, modules: ReadonlySet<string>): boolean {
    if (modules.has(word)) return true;
    let inner = unwrapped(tree);
    while (inner.kind === "Metatype" || inner.kind.startsWith("BoundGeneric"))
      inner = unwrapped(inner.kind === "Metatype" ? inner.children.at(-1)! : inner.children[0]!);
    if (inner.kind !== "Structure" && inner.kind !== "Enum" && inner.kind !== "Class") return false;
    return (
      typeSource(inner, this.writer([]))
        .split("::")[1]!
        .split(".")[0] === word
    );
  }
}

/** What the extension a declaration is in requires, `entity` being its USR's. */
function extensionSignature(entity: TreeNode | null): TreeNode | undefined {
  const context = entity && declared(entity).children[0];
  return context?.kind === "Extension" ? context.children[2] : undefined;
}
/** What a function itself does. */
function ownSignature(entity: TreeNode | null): TreeNode | undefined {
  const type = entity && declared(entity).children.find((c) => c.kind === "Type");
  const inner = type && unwrapped(type);
  return inner?.kind === "DependentGenericType" ? inner.children[0] : undefined;
}
/** What a USR names. */
function declared(entity: TreeNode): TreeNode {
  const inner = entity.children[0]!;
  return entity.kind === "Global" || entity.kind === "Static" ? declared(inner) : entity;
}

/** The mangled type of what a function returns, or a property is. */
const declarationsResult = (node: DeclNode): string =>
  node._kind === "var_decl"
    ? node.interface_type!
    : node._kind === "subscript_decl"
      ? node.element!
      : node.result!;
/** What reads a property or a subscript, which has something else than a getter
 *  now and then. */
const getterOf = (node: DeclNode): DeclNode | undefined =>
  node.accessors?.find((a) => a.get) ??
  (node._kind === "subscript_decl" ? node.accessors?.find((a) => !a.set) : undefined);
const paramsOf = (node: DeclNode): readonly ParameterNode[] | undefined =>
  (node._kind === "subscript_decl" ? getterOf(node) : node)?.params?.params;

const mentionsMember = (tree: TreeNode): boolean =>
  tree.kind === "DependentMemberType" || tree.children.some(mentionsMember);

/** The actor a declaration says it is on, or that it is on none. */
function isolation(node: DeclNode): string[] {
  const on = attribute(node, "nonisolated_attr");
  return [
    node.attrs?.some((a) => a._kind === "custom_attr" && !a.implicit && a.type === "$sScMD")
      ? "@Swift::MainActor"
      : "",
    attribute(node, "preconcurrency_attr") ? "@preconcurrency" : "",
    on ? `nonisolated${on.nonsending ? "(nonsending)" : on.unsafe ? "(unsafe)" : ""}` : "",
  ].filter((a) => a !== "");
}

/** Declare a function in an extension of a type, or in none. */
function inside(at: Context | null, where: readonly Requirement[], declaration: string): string {
  return at ? words("extension", at.path, clause(where), `{ ${declaration} }`) : declaration;
}

/** A way to write a default, and which of the function's generic parameters it has. */
interface DefaultWay {
  readonly generics: readonly number[];
  readonly write: (name: string) => string;
}

/** The functions for one module. */
class ModuleSource implements ClientSource {
  readonly lines: ClientLine[] = [];
  readonly defaults: Default[] = [];
  readonly paths: { of: string; wrapper: number }[] = [];
  readonly types: { of: string; wrapper: number }[] = [];
  readonly refused: Unwritten[] = [];
  readonly imports: readonly string[];
  readonly modules: ReadonlySet<string>;
  private readonly known = new Map<string, number>();
  private readonly pathOf = new Map<string, number>();

  constructor(
    private readonly module: string,
    readonly tree: SourceTree,
  ) {
    this.imports = [
      ...new Set([
        module,
        ...tree.items.flatMap((i) =>
          i._kind === "import_decl" && i.module_path ? [i.module_path[0]!] : [],
        ),
      ]),
    ];
    this.modules = new Set(this.imports);
  }

  add(
    calls: string | null,
    introduced: string | undefined,
    ways: readonly ((name: string) => string)[],
  ): number {
    const key = [introduced, ...ways.map((w) => w(""))].join("\n");
    const before = calls === null ? this.known.get(key) : undefined;
    if (before !== undefined) return before;
    const index = this.lines.length;
    this.known.set(key, index);
    this.lines.push({
      ways: [...new Set(ways.map((w) => w(`bs${index}`)))],
      calls,
      ...(introduced === undefined ? {} : { introduced }),
    });
    return index;
  }

  /** A function that gives a type, which the compiler then describes. */
  type(of: string, name: string): void {
    this.types.push({
      of,
      wrapper: this.add(null, undefined, [
        (wrapper) => `public func ${wrapper}() -> Any.Type { return ${name}.self }`,
      ]),
    });
  }

  selfPath(): void {
    this.paths.push({
      of: SELF_PATH,
      wrapper: this.add(null, undefined, [
        (name) => `public func ${name}<T>(_: T.Type) -> WritableKeyPath<T, T> { return \\T.self }`,
      ]),
    });
  }

  /** A function that assigns the property or subscript `node`, and keeps what
   *  it is given, as a setter does. */
  set(
    node: DeclNode,
    setter: DeclNode,
    context: Context | null,
    h: Header,
    type: string,
    introduced: string | undefined,
  ): void {
    const modifiers = [
      ...isolation(node),
      "public",
      node.static && context ? "static" : "",
      setter.implicit_self_decl?.inout ? "mutating" : "",
    ];
    const target = context ? (node.static ? "Self" : "self") : `${this.module}:`;
    const isSubscript = node._kind === "subscript_decl";
    const params = isSubscript
      ? h.params
          .map(({ type: t, node: p }, i) => `, _ p${i}: ${parameterSource(t, h.writer, p)}`)
          .join("")
      : "";
    const assigned = isSubscript
      ? `${target}[${passedAll(h)}]`
      : `${target}${context ? "." : ":"}${quoted(baseName(node))}`;
    const way =
      (where: readonly Requirement[], own: readonly Requirement[]) =>
      (wrapper: string): string =>
        inside(
          context,
          where,
          words(
            ...modifiers,
            "func",
            `${wrapper}${listed(h.generics)}(_ value: consuming ${type}${params})`,
            clause(own),
            `{ ${assigned} = value }`,
          ),
        );
    this.add(setter.usr!, introduced, [
      way(context?.requires ?? [], h.requires),
      way(copyable(context?.requires ?? []), copyable(h.requires)),
    ]);
  }

  /** A function that calls `node`, which has no symbol. */
  call(
    node: DeclNode,
    context: Context | null,
    h: Header,
    result: string,
    introduced: string | undefined,
  ): void {
    const isInit = node._kind === "constructor_decl";
    const isStatic = isInit || node.static === true;
    const isIsolated = h.params.some((p) => specifiers(p.type).includes("Isolated"));
    const has = (...kinds: readonly string[]): boolean => kinds.some((k) => attribute(node, k));
    const modifiers = [
      ...isolation(node).filter((a) => !isIsolated || !a.startsWith("nonisolated")),
      "public",
      isStatic && context ? "static" : "",
      has("mutating_attr") ||
      (node._kind === "subscript_decl" && getterOf(node)?.implicit_self_decl?.inout)
        ? "mutating"
        : "",
      has("consuming_attr")
        ? "consuming"
        : has("legacy_consuming_attr")
          ? "__consuming"
          : has("borrowing_attr")
            ? "borrowing"
            : "",
    ];
    const passed = h.params.map(({ type, node: p }, i) => passedOn(type, p, `p${i}`));
    const values = passedAll(h);
    const name = baseName(node);
    const way =
      (self: string, where: readonly Requirement[], own: readonly Requirement[]) =>
      (wrapper: string): string => {
        const base = !context ? `${this.module}::` : isStatic ? `${self}.` : "self.";
        const [left, right] = h.params.map((p, i) =>
          specifiers(p.type).includes("InOut") ? `p${i}` : passed[i]!,
        );
        const value = isInit
          ? `${self}(${values})`
          : node._kind === "subscript_decl"
            ? `${isStatic ? self : "self"}[${values}]`
            : node._kind === "var_decl"
              ? `${base}${quoted(name)}`
              : !isOperator(name)
                ? `${base}${quoted(name)}(${values})`
                : right !== undefined
                  ? `${left} ${name} ${right}`
                  : has("postfix_attr")
                    ? `${left}${name}`
                    : `${name}${left}`;
        const gives = isInit ? `${self}${node.failable === undefined ? "" : "?"}` : result;
        return inside(
          context,
          where,
          words(
            ...modifiers,
            "func",
            `${wrapper}${listed(h.generics)}(${h.params.map(({ type, node: p }, i) => `_ p${i}: ${parameterSource(type, h.writer, p)}`).join(", ")})`,
            h.effects,
            gives === "" ? "" : `-> ${gives}`,
            clause(own),
            `{ return ${words(h.effects.includes("throws") ? "try" : "", h.effects.startsWith("async") ? "await" : "", value)} }`,
          ),
        );
      };
    // Only a class has a `Self` that is not the type itself.
    this.add(node.usr!, introduced, [
      way("Self", context?.requires ?? [], h.requires),
      ...(isInit ? [way(context!.path, context!.requires, h.requires)] : []),
      // To read a value is to copy it.
      way("Self", copyable(context?.requires ?? []), copyable(h.requires)),
    ]);
  }

  /** A function that gives a property's key path. Which kind it is, one that
   *  can be written through or not, the object says itself. */
  path(
    node: DeclNode,
    context: Context,
    result: string | null,
    introduced: string | undefined,
  ): void {
    const name = baseName(node);
    // What a protocol asks for and what an extension gives for it are one path.
    const key = `${context.path} ${clause(copyable(context.requires))} ${name}`;
    let wrapper = this.pathOf.get(key);
    if (wrapper === undefined) {
      const way =
        (root: string, kind: string, where = context.requires) =>
        (wrapper: string): string =>
          inside(
            context,
            where,
            words(
              "public static func",
              `${wrapper}() -> ${kind}`,
              `{ return \\${root}.${quoted(name)} }`,
            ),
          );
      const { applied } = context;
      wrapper = this.add(null, introduced, [
        way("Self", "PartialKeyPath<Self>"),
        // `Self` cannot be written for a class others can inherit from. The name
        // of a protocol is another type, `any P`.
        ...(context.isProtocol
          ? []
          : [
              way(applied, `PartialKeyPath<${applied}>`),
              ...(result === null ? [] : [way(applied, `KeyPath<${applied}, ${result}>`)]),
            ]),
        // A key path is only of what can be copied.
        way("Self", "PartialKeyPath<Self>", copyable(context.requires)),
      ]);
      this.pathOf.set(key, wrapper);
    }
    this.paths.push({ of: node.usr!, wrapper });
  }
}

/** What passes all parameters on, with their labels. */
function passedAll(h: Header): string {
  return (
    h.params
      .map(({ label, type, node }, i) => {
        const value = passedOn(type, node, `p${i}`);
        return label === "" ? value : `${NOT_LABELS.has(label) ? quoted(label) : label}: ${value}`;
      })
      .join(", ")
  );
}

/** What passes a parameter on. */
function passedOn(type: TreeNode, node: ParameterNode, name: string): string {
  const how = specifiers(type);
  if (how.includes("InOut")) return `&${name}`;
  const inner = unspecified(type);
  if (isAutoclosure(inner))
    return `${inner.children.some((c) => c.kind === "AsyncAnnotation") ? "await " : ""}${name}()`;
  if (inner.kind === "PackExpansion") return `repeat each ${name}`;
  // Passing on the tuple itself sends SILGen into a loop (Swift 6.4.4).
  if (
    inner.kind === "Tuple" &&
    inner.children.length === 1 &&
    unwrapped(inner.children[0]!.children.at(-1)!).kind === "PackExpansion"
  )
    return `(repeat each ${name})`;
  return how.includes("Owned") || node.consuming ? `consume ${name}` : name;
}
