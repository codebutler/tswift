/**
 * What the SDK's Swift modules declare, from the compiler's reading of their
 * interfaces (`compiler-tree.ts`).
 *
 * Everything goes by the name symbols use. Those of the compiler's tree are
 * nearly always the same; `rename` has the rest: a module can give what it
 * declares another's name (`-module-abi-name`), and so can a type that moved
 * (`@_originallyDefinedIn`).
 */
import { swiftInterface } from "./sdk";
import {
  interfaceFlags,
  interfaceTree,
  type AttributeNode,
  type DeclNode,
  type RequirementNode,
  type SignatureNode,
  type SourceTree,
} from "./compiler-tree";
import {
  child,
  nominalName,
  typeFromTree,
  UnsupportedType,
  type Requirement,
  type SwiftType,
  type TreeNode,
} from "./swift-type";
import { demangleTrees } from "./symbol-catalog";
import type { ImportedKind, ImportedNames } from "./imported-names";

export type NominalKind = "struct" | "enum" | "class" | "protocol";

const NOMINALS: Readonly<Record<string, NominalKind>> = {
  __proto__: null!,
  struct_decl: "struct",
  enum_decl: "enum",
  class_decl: "class",
  protocol: "protocol",
};

/** A type or protocol. */
export interface Nominal {
  readonly name: string;
  /** The module whose interface declares it. */
  readonly module: string;
  readonly kind: NominalKind;
  readonly node: DeclNode;
  /** Itself and the types it is in, the outermost first. */
  readonly chain: readonly DeclNode[];
}

/** Where members are declared: in a type itself, an extension, or a module. */
export interface Scope {
  readonly module: string;
  /** The type's name, or the module's for what is in none. */
  readonly context: string;
  readonly nominal: Nominal | null;
  readonly isExtension: boolean;
  /** The declarations around the members, the outermost first. */
  readonly chain: readonly DeclNode[];
  readonly members: readonly DeclNode[];
}

/** Whether a declaration is `internal`, there for inlined code to use. */
export const isPublic = (node: DeclNode): boolean =>
  node.access === "public" || node.access === "open";

export const attribute = (node: DeclNode, kind: string): AttributeNode | undefined =>
  node.attrs?.find((a) => a._kind === kind);

/** Whether Apple ships a function only as source, compiled into its callers. */
export const isSource = (node: DeclNode): boolean =>
  attribute(node, "always_emit_into_client_attr") !== undefined ||
  node.attrs?.some((a) => a._kind === "export_attr" && a.kind === "implementation") === true;

/** Whether a value is read by a coroutine that lends it, `@_borrowed`, and there
 *  is no getter to call: of a protocol's requirement or of a class's property.
 *  Only Swift can call one. */
export const isLent = (node: DeclNode): boolean => attribute(node, "borrowed_attr") !== undefined;

/** What assigns a property, where anyone can. */
export const setterOf = (node: DeclNode): DeclNode | undefined => {
  const setter = node.accessors?.find((a) => a.set);
  return setter && isPublic(setter) && !availability([setter]).unavailable ? setter : undefined;
};

export interface Availability {
  readonly unavailable?: true;
  readonly deprecated?: true;
  /** The macOS version it needs. */
  readonly introduced?: string;
}

/** The domains that are, or include, a Mac. */
const MAC = new Set(["macOS", "anyAppleOS", "*"]);
/** The language mode everything here is compiled in. */
const LANGUAGE = 5;

/** What a declaration's own attributes and those around it say of macOS. */
export function availability(chain: readonly DeclNode[]): Availability {
  let unavailable = false;
  let deprecated = false;
  const introduced: string[] = [];
  for (const node of chain) {
    for (const a of node.attrs ?? []) {
      if (a._kind !== "available_attr") continue;
      if (
        a.domain === "swift" &&
        a.obsoleted !== undefined &&
        Number.parseFloat(a.obsoleted) <= LANGUAGE
      )
        unavailable = true;
      if (!MAC.has(a.domain!)) continue;
      if (a.unavailable || a.obsoleted !== undefined) unavailable = true;
      if (a.deprecated !== undefined) deprecated = true;
      if (a.introduced !== undefined) introduced.push(a.introduced);
    }
  }
  const newest = introduced
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  return {
    ...(unavailable ? { unavailable: true as const } : {}),
    ...(deprecated ? { deprecated: true as const } : {}),
    ...(newest === undefined ? {} : { introduced: newest }),
  };
}

/** The standard library's concurrency module has the standard library's name
 *  in symbols (`ModuleDecl::getABIName`, lib/AST/Module.cpp:1956). */
const HARD_CODED: ReadonlyMap<string, string> = new Map([["_Concurrency", "Swift"]]);

/** What an imported type is, by how it is mangled. A `typedef` that is a type
 *  of its own is imported as a struct around what it stands for. */
const IMPORTED: Readonly<Record<string, ImportedKind>> = {
  __proto__: null!,
  Structure: "struct",
  TypeAlias: "struct",
  Enum: "enum",
  Class: "class",
  Protocol: "protocol",
};

/** A USR as a symbol. An initializer's is that of what fills in memory it is
 *  given; what is called is the one that also makes the memory. A property or
 *  subscript has a getter even if the interface gives another way to read it. */
export function symbolOf(node: DeclNode): string | null {
  if (!node.usr?.startsWith("s:")) return null;
  const symbol = `$s${node.usr.slice(2)}`;
  if (node._kind === "constructor_decl") return `${symbol.slice(0, -1)}C`;
  if (node._kind !== "var_decl" && node._kind !== "subscript_decl") return symbol;
  return node.static ? `${symbol.slice(0, -2)}gZ` : `${symbol.slice(0, -1)}g`;
}

/** The fields that hold a type, or a protocol's USR. */
const TYPES = new Set([
  "interface_type",
  "result",
  "thrown_type",
  "type",
  "extended_type",
  "superclass_type",
  "raw_type",
  "element",
  "first_type",
  "second_type",
  "protocol",
  "protocols",
  "generic_params",
]);

/** Every type and protocol that `node` mentions. */
function* mangledIn(node: unknown, isType = false): Generator<string> {
  if (typeof node === "string") {
    if (isType && node.startsWith("$s")) yield node;
    else if (isType && node.startsWith("s:")) yield `$s${node.slice(2)}`;
  } else if (Array.isArray(node)) {
    for (const each of node) yield* mangledIn(each, isType);
  } else if (typeof node === "object" && node !== null) {
    for (const [field, value] of Object.entries(node))
      if (field !== "body" && field !== "expression") yield* mangledIn(value, TYPES.has(field));
    if (
      "_kind" in node &&
      (node._kind === "protocol" || node._kind === "typealias") &&
      "usr" in node
    )
      yield* mangledIn(node.usr, true);
  }
}

/** The struct, enum or class that a mangled type is, if it is one. */
function nominalNode(tree: TreeNode): TreeNode | null {
  let node: TreeNode | undefined = tree.children[0];
  while (node && (node.kind === "TypeMangling" || node.kind === "Type"))
    node = node.children.at(-1);
  return node && ["Structure", "Enum", "Class"].includes(node.kind.replace("BoundGeneric", ""))
    ? node
    : null;
}

/** `weak`, or `unowned`, which is weak for a class that is not Swift's. */
function holdsWeakly(property: DeclNode): boolean {
  const how = attribute(property, "reference_ownership_attr");
  if (how?.unowned) throw new UnsupportedType(`an unowned ${property.name!.base_name.name}`);
  return how?.weak === true;
}

function demangled(known: Map<string, TreeNode>, mangled: string): TreeNode {
  const tree = known.get(mangled) ?? demangleTrees([mangled])[0]!;
  known.set(mangled, tree);
  return tree;
}

export class Declarations {
  readonly nominals = new Map<string, Nominal>();
  readonly scopes: Scope[] = [];
  /** The name each module gives what it declares, where not its own. */
  private readonly moduleNames = new Map<string, string>();
  private readonly renamed = new Map<string, string>();
  /** What the aliases declared in types stand for. */
  private readonly aliases = new Map<string, string>();
  private readonly byUsr = new Map<string, string>();
  private readonly trees = new Map<string, TreeNode>();
  private readonly loaded = new Set<string>();
  private readonly read = new Map<string, readonly [path: string, tree: SourceTree]>();
  /** What the C and Objective-C types that are mentioned are. */
  private readonly foreign = new Map<string, ImportedKind>();

  private constructor(
    private readonly imported: ImportedNames,
    private readonly interfaceOf: (module: string) => string | null,
  ) {}

  /** What `modules` declare, and the modules that say how the types those
   *  mention are laid out. */
  static async read(
    modules: readonly string[],
    imported: ImportedNames,
    interfaceOf = swiftInterface,
  ): Promise<Declarations> {
    const out = new Declarations(imported, interfaceOf);
    for (let next = [...modules]; next.length > 0; next = out.missing()) await out.load(next);
    return out;
  }

  private async load(modules: readonly string[]): Promise<void> {
    const read = await Promise.all(
      modules.map(async (module): Promise<[string, SourceTree] | null> => {
        this.loaded.add(module);
        const path = this.interfaceOf(module);
        if (path === null) return null;
        const tree = await interfaceTree(path);
        this.read.set(module, [path, tree]);
        return [module, tree];
      }),
    );
    const found = read.filter((r) => r !== null);
    this.demangle(found.flatMap(([, tree]) => [...mangledIn(tree.items)]));
    for (const [module, { items, source }] of found) {
      const flags = interfaceFlags(source.toString("utf8"));
      const at = flags.indexOf("-module-abi-name");
      const name = at >= 0 ? flags[at + 1]! : HARD_CODED.get(module);
      if (name !== undefined) this.moduleNames.set(module, name);
      this.names(module, items, []);
    }
    for (const [module, { items }] of found) this.index(module, items);
  }

  /** The C types that a module's interface mentions, as symbols name them. */
  importedBy(module: string): string[] {
    const found = new Set<string>();
    const visit = (node: TreeNode): void => {
      if (node.kind in IMPORTED && node.children[0]?.text === "__C") found.add(nominalName(node));
      node.children.forEach(visit);
    };
    for (const mangled of new Set(mangledIn(this.read.get(module)![1].items)))
      visit(this.tree(mangled));
    return [...found].sort();
  }

  private demangle(mangled: readonly string[]): void {
    const fresh = [...new Set(mangled)].filter((m) => !this.trees.has(m));
    const learn = (node: TreeNode): void => {
      const kind = IMPORTED[node.kind];
      if (kind && node.children[0]?.text === "__C") this.foreign.set(nominalName(node), kind);
      node.children.forEach(learn);
    };
    demangleTrees(fresh).forEach((tree, i) => {
      this.trees.set(fresh[i]!, tree);
      learn(tree);
    });
  }

  /** Learn what symbols call each type `items` declare. An extension can be of
   *  an alias, which symbols never name. */
  private names(module: string, items: readonly DeclNode[], chain: readonly DeclNode[]): void {
    for (const node of items) {
      const kind = NOMINALS[node._kind];
      if (kind) {
        const plain = this.declaredName(node);
        const moved = node.attrs?.find(
          (a) => a._kind === "originally_defined_in_attr" && a.platform === "macOS",
        )?.mangling_module;
        const own = plain.slice(0, plain.indexOf("."));
        const home = moved ?? (own === module ? this.moduleNames.get(module) : undefined);
        const name =
          home === undefined || own === "__C" ? plain : `${home}${plain.slice(plain.indexOf("."))}`;
        if (name !== plain) this.renamed.set(plain, name);
        if (node.usr !== undefined) this.byUsr.set(node.usr, name);
      }
      if (node._kind === "typealias" && node.type && node.usr?.startsWith("s:")) {
        const aliased = nominalNode(demangled(this.trees, node.type));
        const alias = demangled(this.trees, `$s${node.usr.slice(2)}`).children[0];
        if (aliased && alias?.kind === "TypeAlias" && alias.children[0]!.kind === "Module")
          this.renamed.set(nominalName(alias), nominalName(aliased));
      }
      if (kind || node._kind === "extension_decl")
        this.names(module, node.members ?? [], [...chain, node]);
    }
  }

  private index(module: string, items: readonly DeclNode[]): void {
    const first = this.scopes.length;
    this.scopes.push({
      module,
      context: this.moduleName(module),
      nominal: null,
      isExtension: false,
      chain: [],
      members: items,
    });
    const visit = (nodes: readonly DeclNode[], chain: readonly DeclNode[]): void => {
      for (const node of nodes) {
        const kind = NOMINALS[node._kind];
        const inside = [...chain, node];
        if (kind) {
          const name = this.name(this.declaredName(node));
          const nominal: Nominal = { name, module, kind, node, chain: inside };
          this.nominals.set(name, nominal);
          this.scopes.push({
            module,
            context: name,
            nominal,
            isExtension: false,
            chain: inside,
            members: node.members ?? [],
          });
        } else if (node._kind === "extension_decl") {
          this.scopes.push({
            module,
            context: this.name(this.nominalOf(node.extended_type!)),
            nominal: null,
            isExtension: true,
            chain: inside,
            members: node.members ?? [],
          });
        } else continue;
        visit(node.members ?? [], inside);
      }
    };
    visit(items, []);
    for (const { context, members } of this.scopes.slice(first)) {
      for (const m of members)
        if (m._kind === "typealias" && m.type)
          this.aliases.set(`${context}.${m.name!.base_name.name}`, m.type);
    }
  }

  /** Modules not read yet that declare a type someone has to know the layout of. */
  private missing(): string[] {
    const out = new Set<string>();
    const wanted = new Set<string>();
    const mention = (type: SwiftType): void => {
      for (const name of namesOf(type)) wanted.add(name);
    };
    for (const mangled of this.trees.keys()) {
      if (!mangled.endsWith("D")) continue;
      try {
        mention(this.type(mangled));
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
      }
    }
    for (const name of wanted) {
      const module = name.split(".")[0]!;
      if (this.nominals.has(name) || module === "__C" || module === "Builtin") continue;
      if (!this.loaded.has(module)) out.add(module);
    }
    return [...out];
  }

  /** Whether an interface declares it, whoever imports it. */
  nominal(name: string): Nominal | undefined {
    return this.nominals.get(name);
  }

  /** What is said of macOS for `nodes` of a scope. An extension need not repeat
   *  that its type, or one around that, is unavailable. */
  availability(
    scope: Pick<Scope, "context" | "chain">,
    ...nodes: readonly DeclNode[]
  ): Availability {
    const path = scope.context.split(".");
    const around = path.flatMap(
      (_, i) =>
        this.nominal(
          path
            .slice(0, i + 1)
            .join("."),
        )?.chain ?? [],
    );
    return availability([...around, ...scope.chain, ...nodes]);
  }

  /** What symbols call a module. */
  moduleName(module: string): string {
    return this.moduleNames.get(module) ?? module;
  }

  /** What symbols call a type that the compiler's tree calls `name`. */
  name(name: string): string {
    const direct = this.renamed.get(name);
    if (direct !== undefined) return direct;
    // One nested in a type that moved.
    const parts = name.split(".");
    for (let i = parts.length - 1; i >= 2; i--) {
      const outer = this.renamed.get(
        parts
          .slice(0, i)
          .join("."),
      );
      if (outer !== undefined) return [outer, ...parts.slice(i)].join(".");
    }
    return name;
  }

  /** What the tree calls a type it declares. */
  private declaredName(node: DeclNode): string {
    // `any Copyable` is `Any`, so not every protocol's type names it.
    return node._kind === "protocol" && node.usr!.startsWith("s:")
      ? nominalName(demangled(this.trees, `$s${node.usr!.slice(2)}`).children[0]!)
      : this.nominalOf(node.interface_type!);
  }

  /** The name of the type in `Type` or `Type.Type`, as the tree has it. */
  private nominalOf(mangled: string): string {
    let node = this.trees.get(mangled)!.children[0]!;
    while (
      [
        "TypeMangling",
        "Type",
        "Metatype",
        "ExistentialMetatype",
        "ProtocolList",
        "TypeList",
      ].includes(node.kind)
    ) {
      const inner = node.children.at(-1);
      if (!inner) throw new Error(`${mangled} names no type`);
      node = inner;
    }
    return nominalName(node);
  }

  /** The name of the type that `mangled` is or applies, or null if it is not a
   *  struct, enum or class. */
  typeName(mangled: string): string | null {
    const node = nominalNode(demangled(this.trees, mangled));
    return node && this.name(nominalName(node));
  }

  /** The interfaces read, with where they are. */
  interfaces(): [module: string, path: string, tree: SourceTree][] {
    return [...this.read].map(([module, [path, tree]]) => [module, path, tree]);
  }

  /** What a type the tree mentions is made of, by the names the tree has. */
  tree(mangled: string): TreeNode {
    return demangled(this.trees, mangled);
  }

  /** What a declaration's USR says of it, which is its symbol's name: where it
   *  is, and what it requires that where it is does not. A declaration that
   *  Objective-C can see has another kind of USR, as an extension has, and null.
   *  Ask for many at once. */
  entities(usrs: readonly string[]): (TreeNode | null)[] {
    const symbols = usrs.map((usr) =>
      usr.startsWith("s:") && !usr.startsWith("s:e:") ? `$s${usr.slice(2)}` : null,
    );
    this.demangle(symbols.filter((s) => s !== null));
    return symbols.map((s) => (s === null ? null : this.trees.get(s)!));
  }

  /** A type the tree mentions. */
  type(mangled: string): SwiftType {
    const node = demangled(this.trees, mangled).children[0];
    if (node?.kind !== "TypeMangling") throw new UnsupportedType(`${mangled} is not a type`);
    return this.renamedType(typeFromTree(child(node, "Type")!));
  }

  /** `type` with the names symbols use. */
  renamedType(type: SwiftType): SwiftType {
    const each = (types: readonly SwiftType[]): SwiftType[] =>
      types.map((t) => this.renamedType(t));
    switch (type.k) {
      case "nominal":
        return {
          ...type,
          name: this.name(type.name),
          ...(type.args ? { args: each(type.args) } : {}),
        };
      case "member":
        return {
          ...type,
          base: this.renamedType(type.base),
          ...(type.protocol ? { protocol: this.name(type.protocol) } : {}),
        };
      case "function":
        return {
          ...type,
          params: each(type.params),
          result: this.renamedType(type.result),
          ...(type.thrown ? { thrown: this.renamedType(type.thrown) } : {}),
        };
      case "tuple":
        return { ...type, elements: each(type.elements) };
      case "metatype":
      case "inout":
        return { ...type, of: this.renamedType(type.of) };
      case "existential":
        return {
          ...type,
          protocols: type.protocols.map((p) => this.name(p)),
          ...(type.superclass ? { superclass: this.renamedType(type.superclass) } : {}),
        };
      default:
        return type;
    }
  }

  /** The name of the protocol with this USR. */
  protocol(usr: string): string {
    const known = this.byUsr.get(usr);
    if (known !== undefined) return known;
    if (!usr.startsWith("s:")) return `__C.${usr.slice(usr.lastIndexOf(")") + 1)}`;
    return this.name(nominalName(demangled(this.trees, `$s${usr.slice(2)}`).children[0]!));
  }

  /** What a signature requires, but for what the runtime knows nothing of. The
   *  compiler has left out all that follows from the rest, and its order is
   *  that in which witness tables are passed. */
  requirements(nodes: readonly RequirementNode[] | undefined): Requirement[] {
    return (nodes ?? []).flatMap((r): Requirement[] => {
      const type = this.type(r.first_type);
      switch (r.kind) {
        case "conforms_to": {
          const protocol = this.protocol(r.protocol!);
          return this.isMarker(protocol) ? [] : [{ k: "conforms", type, protocol }];
        }
        case "same_type":
          return [{ k: "same", type, to: this.type(r.second_type!) }];
        case "subclass_of":
          return [{ k: "superclass", type, to: this.type(r.second_type!) }];
        case "has_layout":
          return [{ k: "layout", type }];
        case "same_shape":
          return [];
      }
    });
  }

  /** How many generic parameters there are at each depth. */
  depths(signature: SignatureNode | undefined): number[] {
    const out: number[] = [];
    for (const mangled of signature?.generic_params ?? []) {
      const type = this.type(mangled);
      if (type.k === "param") out[type.depth] = (out[type.depth] ?? 0) + 1;
    }
    return Array.from(out, (n) => n ?? 0);
  }

  /** A protocol without a witness table. */
  isMarker(name: string): boolean {
    const found = this.nominals.get(name);
    return found !== undefined && attribute(found.node, "marker_attr") !== undefined;
  }

  /** The protocols a type or extension conforms to, and a class's superclass. */
  conformances(node: DeclNode): string[] {
    const { protocols = [], conformances = [], superclass_type: superclass } = node.inherits ?? {};
    const above = superclass === undefined ? null : this.type(superclass);
    return (
      [...protocols, ...conformances.map((c) => c.protocol)]
        .map((p) => this.protocol(p))
        .concat(above?.k === "nominal" ? [above.name] : [])
    );
  }

  /** The protocols that a protocol directly refines. */
  refined(name: string): string[] {
    const found = this.nominals.get(name);
    return found?.kind === "protocol"
      ? (found.node.inherits?.protocols ?? []).map((p) => this.protocol(p))
      : [];
  }

  inherits(protocol: string, ancestor: string, seen = new Set<string>()): boolean {
    if (seen.has(protocol)) return false;
    seen.add(protocol);
    return (
      this.refined(protocol)
        .some((p) => p === ancestor || this.inherits(p, ancestor, seen))
    );
  }

  /** Whether only a class can conform. */
  isClassBound(protocol: string): boolean {
    if (protocol === "Swift.AnyObject" || protocol.startsWith("__C.")) return true;
    const found = this.nominals.get(protocol);
    if (found?.kind !== "protocol") throw new UnsupportedType(`${protocol} not declared`);
    const own = this.requirements(found.node.requirement_signature?.requirements);
    return (
      own.some((r) => (r.k === "layout" || r.k === "superclass") && r.type.k === "param") ||
      this.refined(protocol)
        .some((p) => this.isClassBound(p))
    );
  }

  /** The protocol that first declares an associated type, of those a type
   *  conforms to and what they refine. */
  declaring(name: string, protocols: readonly string[], seen = new Set<string>()): string | null {
    for (const p of protocols) {
      if (seen.has(p)) continue;
      seen.add(p);
      // `associatedtype Element` in RandomAccessCollection restates Sequence's.
      const above = this.declaring(name, this.refined(p), seen);
      if (above) return above;
      if (
        this.nominals
          .get(p)
          ?.node.members?.some(
            (m) => m._kind === "associated_type_decl" && m.name?.base_name.name === name,
          )
      )
        return p;
    }
    return null;
  }

  /** `type`, declared in `nominal`, where that is applied to `args`: those of
   *  the types it is in, then its own. */
  applied(type: SwiftType, nominal: Nominal, args: readonly SwiftType[]): SwiftType {
    const depths = this.depths(nominal.node.generic_signature);
    const fill = (t: SwiftType): SwiftType => {
      switch (t.k) {
        case "param":
          return (
            args[
              depths
                .slice(0, t.depth)
                .reduce((a, b) => a + b, 0) + t.index
            ] ?? t
          );
        case "nominal":
          return t.args ? { ...t, args: t.args.map(fill) } : t;
        case "tuple":
          return { ...t, elements: t.elements.map(fill) };
        case "member":
          return this.member({ ...t, base: fill(t.base) });
        default:
          return t;
      }
    };
    return fill(type);
  }

  /** What an associated type is for a type that is known, `Int.Stride`. */
  private member(type: SwiftType & { k: "member" }): SwiftType {
    const { base, name } = type;
    if (base.k !== "nominal") return type;
    const nested = this.nominals.get(`${base.name}.${name}`);
    if (nested)
      return { k: "nominal", name: nested.name, ...(base.args ? { args: base.args } : {}) };
    const alias = this.aliases.get(`${base.name}.${name}`);
    const owner = this.nominals.get(base.name);
    if (!owner) return type;
    if (alias !== undefined) return this.applied(this.type(alias), owner, base.args ?? []);
    const above = owner.node.inherits?.superclass_type;
    if (above === undefined) return type;
    const inherited = this.member({
      ...type,
      base: this.applied(this.type(above), owner, base.args ?? []),
    });
    return inherited.k === "member" ? type : inherited;
  }

  /** What each associated type of a type is, by `Protocol.Name`, in the type's
   *  own parameters. An interface writes every one out, as a type inside it or
   *  an alias, or inside the superclass that has it. */
  associatedTypes({ name, node }: Nominal, conforms: Iterable<string>): Map<string, SwiftType> {
    const args = this.depths(node.generic_signature)
      .flatMap((n, depth) =>
        Array.from({ length: n }, (_, index): SwiftType => ({ k: "param", depth, index })),
      );
    const base: SwiftType = { k: "nominal", name, ...(args.length > 0 ? { args } : {}) };
    const out = new Map<string, SwiftType>();
    for (const protocol of conforms) {
      for (const m of this.nominals.get(protocol)?.node.members ?? []) {
        const associated = m._kind === "associated_type_decl" ? m.name!.base_name.name! : null;
        if (associated === null || this.declaring(associated, [protocol]) !== protocol) continue;
        try {
          const is = this.member({ k: "member", base, name: associated, protocol });
          if (is.k !== "member" || is.base !== base) out.set(`${protocol}.${associated}`, is);
        } catch (e) {
          if (!(e instanceof UnsupportedType)) throw e;
        }
      }
    }
    return out;
  }

  /** What a C or Objective-C type is. */
  importedKind(name: string): ImportedKind | undefined {
    return this.imported.kind(name) ?? this.foreign.get(name);
  }

  /** Whether a type is generic over a number, `InlineArray<let count: Int, …>`.
   *  The compiler's tree gives no kind for a parameter, but one that counts the
   *  elements of a fixed array is a number. */
  countsElements(nominal: Nominal): boolean {
    const counts = (node: TreeNode): boolean =>
      (node.kind === "BuiltinFixedArray" &&
        node.children[0]!.children[0]!.kind === "DependentGenericParamType") ||
      node.children.some(counts);
    return (
      this.stored(nominal)
        .some((m) => counts(demangled(this.trees, m.interface_type!)))
    );
  }

  /** The properties that take up space in a value. */
  stored(nominal: Nominal): DeclNode[] {
    return (nominal.node.members ?? []).filter(
      (m) => m._kind === "var_decl" && !m.static && attribute(m, "has_storage_attr") !== undefined,
    );
  }

  /** The modules that declare a property or subscript that is some type
   *  which conforms to a protocol, and which one is not said. */
  withOpaqueValues(): string[] {
    const isOpaque = (node: TreeNode): boolean =>
      node.kind === "OpaqueType" || node.children.some(isOpaque);
    const has = ({ members }: Scope): boolean =>
      members.some(
        (m) =>
          (m._kind === "var_decl" || m._kind === "subscript_decl") &&
          isPublic(m) &&
          isOpaque(demangled(this.trees, m.interface_type!)),
      );
    return [...new Set(this.scopes.flatMap((s) => (has(s) ? [s.module] : [])))];
  }

  /** The types of those. */
  fields(nominal: Nominal): { readonly type: SwiftType; readonly isWeak: boolean }[] {
    return (
      this.stored(nominal)
        .map((m) => ({ type: this.type(m.interface_type!), isWeak: holdsWeakly(m) }))
    );
  }
}

/** Every type and protocol in a type. */
export function* namesOf(type: SwiftType): Generator<string> {
  switch (type.k) {
    case "nominal":
      yield type.name;
      for (const a of type.args ?? []) yield* namesOf(a);
      break;
    case "function":
      for (const p of [...type.params, type.result, ...(type.thrown ? [type.thrown] : [])])
        yield* namesOf(p);
      break;
    case "tuple":
      for (const e of type.elements) yield* namesOf(e);
      break;
    case "metatype":
    case "inout":
      yield* namesOf(type.of);
      break;
    case "member":
      yield* namesOf(type.base);
      break;
    case "existential":
      yield* type.protocols;
      if (type.superclass) yield* namesOf(type.superclass);
      break;
    case "opaque":
      if (type.type) yield* namesOf(type.type);
      break;
    default:
      break;
  }
}
