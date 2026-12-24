/**
 * TypeScript declarations for every function in the catalog.
 *
 * One file per module. `Text` there is both the type of a value and the type
 * itself, called to make one. Signatures follow how `FunctionLibrary` takes
 * arguments: unlabelled ones by position, labelled ones in one object, and a
 * closure last. What Swift infers, TypeScript infers where a closure or result
 * shows it: `onChange({ of: count }, (old, now) => …)`.
 */
import { associatedKey, type GenericType, type KeptTypes } from "./type-parameters";
import { isPlainResult } from "../runtime/function-call";
import type { CatalogFunction, CatalogParam, FunctionCatalog } from "./function-catalog";
import { typeKey, type SwiftType } from "./swift-type";

export interface DeclarationInput {
  readonly catalog: FunctionCatalog;
  /** What a library that is not Apple's has in the catalog. */
  readonly added?: FunctionCatalog["functions"];
  /** The protocols each type and protocol says it conforms to. */
  readonly conformances: ReadonlyMap<string, ReadonlySet<string>>;
  readonly cases: ReadonlyMap<string, readonly EnumCase[]>;
  /** The types whose declarations are written. */
  readonly types: ReadonlyMap<string, GenericType>;
  readonly kept: KeptTypes;
  /** The associated types there were when a type's declaration was written, if
   *  that is not now: a protocol of Apple's gets none for another library. */
  readonly writtenWith?: (name: string) => readonly string[] | undefined;
  /** The fields of a C struct, or an enum's `rawValue`. */
  readonly structFields: (
    name: string,
  ) => readonly { readonly name: string; readonly type: string }[] | null;
}

export interface EnumCase {
  readonly name: string;
  /** What it carries, or null if that has no type here. */
  readonly payload: readonly CatalogParam[] | null;
  /** The macOS version it needs, where that is not its enum's. */
  readonly introduced?: string;
}

/** Swift types that are JavaScript's own values here. */
const PRIMITIVES: Readonly<Record<string, { in: string; out: string }>> = {
  "Swift.String": { in: "string", out: "string" },
  "Swift.Character": { in: "string", out: "string" },
  "Swift.StaticString": { in: "string", out: "SwiftObject" },
  "Swift.Bool": { in: "boolean", out: "boolean" },
  ...Object.fromEntries(
    ["Swift.Double", "Swift.Float", "CoreGraphics.CGFloat"].map((n) => [
      n,
      { in: "number", out: "number" },
    ]),
  ),
  ...Object.fromEntries(
    ["Int8", "Int16", "Int32", "UInt8", "UInt16", "UInt32"].map((n) => [
      `Swift.${n}`,
      { in: "number | bigint", out: "number" },
    ]),
  ),
  ...Object.fromEntries(
    ["Int", "UInt", "Int64", "UInt64"].map((n) => [
      `Swift.${n}`,
      { in: "number | bigint", out: "number | bigint" },
    ]),
  ),
};

/** What a value of each JavaScript type is to Swift when nothing says more. */
const NATURAL: readonly [swift: string, script: string][] = [
  ["Swift.String", "string"],
  ["Swift.Double", "number"],
  ["Swift.Int", "bigint"],
  ["Swift.Bool", "boolean"],
];

/** What the Swift value standing for a TypeScript object conforms to:
 *  `BSValue` in `trampoline/swiftui_adapters.swift`. */
export const OBJECT_PROTOCOLS: readonly string[] = [
  "Swift.Hashable",
  "Swift.Equatable",
  "Swift.Identifiable",
];

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Overloads that differ only by how many arguments their closures take, the
 *  most first: TypeScript gives a closure's parameters their types from the
 *  first overload it tries, and a closure may leave arguments out. */
function byArity(functions: readonly CatalogFunction[]): CatalogFunction[] {
  const arity = (t: SwiftType): number =>
    t.k === "function"
      ? t.params.length
      : t.k === "nominal" && t.args?.[0]?.k === "function"
        ? t.args[0].params.length
        : 0;
  const groups = new Map<string, CatalogFunction[]>();
  for (const f of functions) {
    const key = JSON.stringify(
      f.params.map((p) => [p.label, arity(p.type) > 0 ? "closure" : p.type]),
    );
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const most = (f: CatalogFunction): number => f.params.reduce((n, p) => n + arity(p.type), 0);
  return [...groups.values()].flatMap((g) => g.sort((a, b) => most(b) - most(a)));
}

/** A type that cannot be passed or described. */
class Unsupported extends Error {}

interface Scope {
  readonly fn: CatalogFunction;
  /** Parameters that are type parameters in TypeScript too, by key. */
  readonly generics: ReadonlyMap<string, string>;
  /** The same of the type a member is in, and a protocol's associated types. */
  readonly own?: ReadonlyMap<string, string>;
  /** Whether what is written comes from Swift: TypeScript takes the `T` of
   *  `stride({ from: 0, to: 5 })` to be `0 | 5`, and Swift gives 3. */
  readonly received?: boolean;
}

/** Not a type's name but `within` for the static members a protocol gives each
 *  type that conforms: `Self` is that type, a parameter. */
const EACH_TYPE = "";

/** Whether two functions of one name have the same labels too, or are both a property. */
const isSpelledAs = (a: CatalogFunction, b: CatalogFunction): boolean =>
  a.kind === b.kind &&
  a.params.length === b.params.length &&
  a.params.every((p, i) => p.label === b.params[i]!.label);

/** The function that a type outside any is written for. */
const NO_FUNCTION: CatalogFunction = {
  symbol: "",
  context: "",
  kind: "function",
  params: [],
  result: { k: "tuple", elements: [] },
  generics: [],
  requirements: [],
};

/** The parameter that an associated type is one of. */
function rootOf(type: SwiftType): string | null {
  let base = type;
  while (base.k === "member") base = base.base;
  return base.k === "param" ? typeKey(base) : null;
}

function isVariadic(
  type: SwiftType,
): type is SwiftType & { readonly k: "nominal"; readonly args: readonly SwiftType[] } {
  return type.k === "nominal" && type.variadic === true;
}

interface Argument {
  readonly text: string;
  readonly optional: boolean;
}

/** One name in an interface: a property, a function, or a value that can be
 *  called too. */
interface Member {
  readonly name: string;
  readonly value?: string;
  /** What may be assigned to it. */
  readonly setter?: string;
  readonly signatures: readonly Signature[];
}

/** `<T>(arg: T)` and what it gives. */
interface Signature {
  readonly head: string;
  readonly result: string;
}

/** What two results have in common, `Array<unknown>` of `Array<A>` and
 *  `Array<B>`, or null if they are of different types. */
function shared(a: string, b: string): string | null {
  if (a === b) return a;
  if (a.includes("=>") || b.includes("=>")) return null;
  if (a.endsWith(" | null") && b.endsWith(" | null")) {
    const both = shared(a.slice(0, -" | null".length), b.slice(0, -" | null".length));
    return both && `${both} | null`;
  }
  const parts = (text: string): { name: string; args: string[] } | null => {
    const open = text.indexOf("<");
    if (open <= 0 || !text.endsWith(">") || /[[{|&]/.test(text.slice(0, open))) return null;
    const args = [""];
    let depth = 0;
    for (const c of text.slice(open + 1, -1)) {
      if (c === "," && depth === 0) args.push("");
      else args[args.length - 1] += c;
      if ("<[{(".includes(c)) depth++;
      else if (">]})".includes(c) && --depth < 0) return null;
    }
    return { name: text.slice(0, open), args: args.map((x) => x.trim()) };
  };
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y || x.name !== y.name) return null;
  const args = Array.from(
    { length: Math.min(x.args.length, y.args.length) },
    (_, i) => shared(x.args[i]!, y.args[i]!) ?? "unknown",
  );
  return `${x.name}<${args.join(", ")}>`;
}

/** One for each way of calling: Swift chooses among functions with the same
 *  arguments by what is known of their types, `flatMap` by how a publisher
 *  fails, and TypeScript takes the first. So one of those gives what is true of
 *  all, unless they give different types altogether. */
function distinct(signatures: readonly Signature[]): Signature[] {
  const out: Signature[] = [];
  for (const s of signatures) {
    const at = out.findIndex((o) => o.head === s.head && shared(o.result, s.result) !== null);
    if (at < 0) out.push(s);
    else out[at] = { head: s.head, result: shared(out[at]!.result, s.result)! };
  }
  return out;
}

const write = ({ head, result }: Signature): string => `${head}: ${result}`;

export class SwiftDeclarations {
  private readonly names = new Set<string>();
  private readonly children = new Map<string, string[]>();

  constructor(private readonly input: DeclarationInput) {
    const { catalog } = input;
    const add = (name: string): void => {
      if (this.names.has(name) || !name.includes(".")) return;
      this.names.add(name);
      const parent = name.slice(0, name.lastIndexOf("."));
      this.children.set(parent, [...(this.children.get(parent) ?? []), name]);
      add(parent);
    };
    for (const name of [
      ...Object.keys(catalog.descriptors),
      ...Object.keys(catalog.functions),
      ...Object.keys(catalog.imported),
    ])
      add(name);
    this.findPlainNames();
  }

  modules(): string[] {
    return [...new Set([...this.names].map((n) => n.split(".")[0]!))].sort();
  }

  /** The declarations of one module. Those of a library that is not Apple's
   *  import the package, and say what it adds to Apple's types. */
  render(module: string, own: readonly string[] = []): string {
    const from = (m: string): string =>
      own.length === 0 || own.includes(m) ? `./${m}` : `tswift/internal/api/${m}`;
    const swiftui = own.length === 0 ? "../../src/swiftui" : "tswift/internal/swiftui";
    const names = [...this.names]
      .filter((n) => n.startsWith(`${module}.`))
      .sort();
    const body = names
      .map((n) => this.type(n, module))
      .join("\n");
    const free = this.functions(module, module);
    const added =
      own.length === 0
        ? []
        : this.modules()
            .filter((m) => m !== module)
            .flatMap((m) => {
              const text = this.additions(m);
              return text === "" ? [] : [`declare module ${JSON.stringify(from(m))} {\n${text}\n}`];
            });
    const all = [body, free, ...added].join("\n");
    const helpers = [
      "Bound",
      "cases",
      "Content",
      "holds",
      "Inout",
      "instance",
      "members",
      "Metatype",
      "Model",
      "ObjCObject",
      "Of",
      "SwiftMetatype",
      "SwiftObject",
      "Taken",
      "Widened",
    ].filter((h) => new RegExp(`(?<![\\w$.])${h}(?![\\w$])`).test(all));
    const used = this.modules()
      .filter((m) =>
        new RegExp(`(?<![\\w$."])${m}\\.`).test(m === module ? added.join("\n") : all),
      );
    return [
      `// AUTO-GENERATED from ${own.length === 0 ? "the SDK" : `the interface of ${module}`} — do not edit.`,
      ...(own.length === 0 ? [] : [`import "./${module}.library";`]),
      `import { typeObject } from "${swiftui}/swift";`,
      `import type { ${helpers.join(", ")} } from "${swiftui}/types";`,
      ...used.map((m) => `import type * as ${m} from "${from(m)}";`),
      "",
      all,
      "",
    ].join("\n");
  }

  /** What `input.added` has of a module's types, for TypeScript to add to what
   *  it knows of them. */
  private additions(module: string): string {
    const functions = this.input.added ?? {};
    return (
      Object.keys(functions)
        .filter((n) => n.startsWith(`${module}.`))
        .sort()
        .flatMap((name) => {
          const flat = this.flat(name);
          const of = (isStatic: boolean): string =>
            this.members(
              name,
              module,
              Object.entries(functions[name]!)
                .map(([n, f]) => [
                  n,
                  f.filter((x) => (x.isStatic ?? false) === isStatic && !x.internal),
                ]),
            );
          return [
            [`${flat}$${this.interfaceParameters(name)}`, of(false)],
            [`${flat}$Own`, of(true)],
          ].flatMap(([to, text]) => (text === "" ? [] : [`export interface ${to} {${text}\n}`]));
        })
        .join("\n")
    );
  }

  // ── Types ─────────────────────────────────────────────────────

  private flat(name: string): string {
    return (
      name
        .split(".")
        .slice(1)
        .join("$")
    );
  }

  private reference(name: string, from: string, suffix = ""): string {
    const module = name.split(".")[0]!;
    return `${module === from ? "" : `${module}.`}${this.flat(name)}${suffix}`;
  }

  /** The type parameters a type has here, by what each is of: a parameter it
   *  has in Swift, or a protocol's associated type, `Swift.Sequence.Element`,
   *  its own first. */
  private readonly parametersOf = new Map<string, ReadonlyMap<string, string>>();

  private kept(name: string): ReadonlyMap<string, string> {
    const known = this.parametersOf.get(name);
    if (known) return known;
    const out = new Map<string, string>();
    if (this.isProtocol(name)) {
      const used = new Set<string>();
      for (const protocol of [name, ...[...this.conformsTo(name)].sort()]) {
        for (const key of this.input.writtenWith?.(name) ?? this.input.kept.associated) {
          if (key.slice(0, key.lastIndexOf(".")) !== protocol || out.has(key)) continue;
          let text = key.slice(key.lastIndexOf(".") + 1);
          // One of a type's name would hide the type.
          while (used.has(text) || this.names.has(`${name.split(".")[0]}.${text}`)) text += "$";
          used.add(text);
          out.set(key, text);
        }
      }
    } else {
      const { depths, kept } = this.input.kept.parameters[name] ?? { depths: [], kept: [] };
      const keys = depths.flatMap((n, depth) =>
        Array.from({ length: n }, (_, index) => `T${depth}_${index}`),
      );
      for (const i of kept) out.set(keys[i]!, `A${i}`);
    }
    this.parametersOf.set(name, out);
    return out;
  }

  /** `<A0 = unknown>`, to declare them. */
  private parameters(name: string): string {
    const kept = [
      ...this.kept(name)
        .values(),
    ];
    return kept.length > 0 ? `<${kept.map((p) => `${p} = unknown`).join(", ")}>` : "";
  }

  /** The same of an interface, which says that one of `Text` is one of `View`.
   *  It is so because no argument is written with a type's own parameter, only
   *  what a closure is given. TypeScript checks that, and would compare all
   *  members of `Array<A>` and `Array<B>` to find out by itself: 100 times the
   *  work, in each file that passes a closure an array. */
  private interfaceParameters(name: string): string {
    const kept = [
      ...this.kept(name)
        .values(),
    ];
    return kept.length > 0 ? `<${kept.map((p) => `out ${p} = unknown`).join(", ")}>` : "";
  }

  private applied(name: string): string {
    return this.withArguments([
      ...this.kept(name)
        .values(),
    ]);
  }

  private withArguments(args: readonly string[]): string {
    const needed = args.slice(0, args.findLastIndex((a) => a !== "unknown") + 1);
    return needed.length > 0 ? `<${needed.join(", ")}>` : "";
  }

  /** A protocol that a type conforms to, with what its associated types are
   *  there. */
  private conformance(name: string, protocol: string, module: string): string {
    return `${this.reference(protocol, module)}${this.withArguments(this.conformanceArguments(name, protocol, module))}`;
  }

  private conformanceArguments(name: string, protocol: string, module: string): string[] {
    return [
      ...this.kept(protocol)
        .keys(),
    ].map((key) => this.associatedIn(name, key, module));
  }

  /** What an associated type of a protocol is in a type that conforms. */
  private associatedIn(name: string, key: string, module: string): string {
    const own = this.kept(name);
    if (this.isProtocol(name)) return own.get(key) ?? "unknown";
    const is = this.input.types
      .get(name)
      ?.associated.get(key);
    return is === undefined
      ? "unknown"
      : (this.result({ ...NO_FUNCTION, result: is }, module, {
          fn: NO_FUNCTION,
          generics: new Map(),
          own,
        }) ?? "unknown");
  }

  /** Every protocol that a type conforms to, and its superclasses. */
  private readonly supertypesOf = new Map<string, readonly string[]>();

  private supertypes(name: string): readonly string[] {
    const known = this.supertypesOf.get(name);
    if (known) return known;
    const all = [...this.conformsTo(name)]
      .filter((p) => p !== name && this.names.has(p))
      .sort();
    this.supertypesOf.set(name, all);
    return all;
  }

  /** Those of them that none of the others conforms to. */
  private bases(name: string): string[] {
    const all = this.supertypes(name);
    return all.filter(
      (p) =>
        !all.some(
          (q) =>
            q !== p &&
            this.supertypes(q)
              .includes(p) &&
            !this.supertypes(p)
              .includes(q),
        ),
    );
  }

  /** What a type declares. A class that lets a property of its superclass be
   *  assigned has the setter, and the superclass how to read it. */
  private instanceFunctions(name: string): [string, readonly CatalogFunction[]][] {
    const functions = this.input.catalog.functions[name] ?? {};
    const read = Object.keys(functions)
      .flatMap((n) => {
        const property = n.endsWith("=") ? n.slice(0, -1) : "";
        if (property === "" || property in functions) return [];
        const from = [...this.conformsTo(name)].find(
          (s) =>
            !this.isProtocol(s) &&
            this.input.catalog.functions[s]?.[property]?.some((f) => f.kind === "getter"),
        );
        return from === undefined
          ? []
          : [[property, this.input.catalog.functions[from]![property]!] as const];
      });
    return [...Object.entries(functions), ...read].map(([n, f]) => [
      n,
      f.filter(
        (x) => !x.isStatic && !x.internal && !this.isEachTypesOwn(x, f) && !this.isAnothers(n, x),
      ),
    ]);
  }

  /** Whether a protocol gives a member only to types that conform to another
   *  one too, which declares it: they have it from that one. `RawRepresentable`
   *  has a `hashValue` for what is `Hashable`. */
  private isAnothers(name: string, fn: CatalogFunction): boolean {
    if (!this.isProtocol(fn.context)) return false;
    const implied = this.conformsTo(fn.context);
    return fn.requirements.some(
      (r) =>
        r.k === "conforms" &&
        r.type.k === "param" &&
        r.type.depth === 0 &&
        r.protocol !== fn.context &&
        !implied.has(r.protocol) &&
        [r.protocol, ...this.conformsTo(r.protocol)].some(
          (p) =>
            p !== fn.context &&
            this.input.catalog.functions[p]?.[name]?.some(
              (f) => f.requirement && !f.isStatic && isSpelledAs(f, fn),
            ),
        ),
    );
  }

  /** The names of the members that a type itself declares. */
  private readonly declaredNames = new Map<string, ReadonlySet<string>>();

  private declares(name: string): ReadonlySet<string> {
    const known = this.declaredNames.get(name);
    if (known) return known;
    const names = new Set(
      this.membersOf(name, name.split(".")[0]!, this.instanceFunctions(name))
        .map((m) => m.name),
    );
    this.declaredNames.set(name, names);
    return names;
  }

  /** The parameters of a type, or what those of one it conforms to are in it. */
  private argumentsOf(name: string, supertype: string, module: string): string[] {
    return supertype === name
      ? [
          ...this.kept(name)
            .values(),
        ]
      : this.conformanceArguments(name, supertype, module);
  }

  private instanceOf(name: string, types: readonly string[], module: string): string {
    const each = types.map((t) => {
      const args = this.argumentsOf(name, t, module);
      return `readonly ${JSON.stringify(t)}: ${args.length > 0 ? `readonly [${args.join(", ")}]` : "true"}`;
    });
    return `\n  readonly [instance]: { ${each.join("; ")} };`;
  }

  /** What the associated types that these protocols declare are in a type. */
  private heldBy(name: string, types: readonly string[], module: string): string {
    const held = types
      .filter((t) => this.isProtocol(t))
      .flatMap((p) =>
        this.input.kept.associated
          .filter((key) => key.slice(0, key.lastIndexOf(".")) === p)
          .map((key) => `readonly ${JSON.stringify(key)}: ${this.associatedIn(name, key, module)}`),
      );
    return held.length > 0 ? `\n  readonly [holds]: { ${held.join("; ")} };` : "";
  }

  /** What an interface has to say again of all that it extends. It cannot
   *  extend two that differ in a member, so one that they do not declare alike
   *  is written with all that each of them says. */
  private combined(name: string, module: string): string {
    const bases = this.bases(name);
    if (bases.length === 0) return "";
    const all = [name, ...this.supertypes(name)];
    const sources = [[name], ...bases.map((b) => [b, ...this.supertypes(b)])];
    const names = [...new Set(all.flatMap((t) => [...this.declares(t)]))].sort();
    const members = names.flatMap((member) => {
      const declarers = sources
        .map((types) =>
          types.filter((t) =>
            this.declares(t)
              .has(member),
          ),
        )
        .filter((types) => types.length > 0);
      if (new Set(declarers.map((types) => types.join())).size < 2) return [];
      const written = declarers.map((types) =>
        this.text([this.merged(name, member, types, module)]),
      );
      return new Set(written).size < 2
        ? []
        : [
            this.merged(
              name,
              member,
              all.filter((t) =>
                this.declares(t)
                  .has(member),
              ),
              module,
            ),
          ];
    });
    return `${this.instanceOf(name, all, module)}${this.heldBy(name, all, module)}${this.text(members)}`;
  }

  /** A member as all of these types declare it, in the terms of one that
   *  conforms to them. */
  private merged(name: string, member: string, types: readonly string[], module: string): Member {
    const found = types.map((t) => {
      const functions = this.instanceFunctions(t)
        .filter(([n]) => n === member || `$${n}` === member);
      return (
        this.membersOf(t, module, functions, "member", name)
          .find((m) => m.name === member)!
      );
    });
    const values = [...new Set(found.flatMap((m) => m.value ?? []))];
    return {
      name: member,
      value:
        values.length > 1
          ? values
              .map((v) => this.grouped(v, true))
              .join(" & ")
          : values[0],
      setter: found.find((m) => m.setter !== undefined)?.setter,
      signatures: [
        ...new Map(
          found
            .flatMap((m) => m.signatures)
            .map((s) => [write(s), s]),
        ).values(),
      ],
    };
  }

  private isObjC(name: string): boolean {
    const kind = this.input.catalog.imported[name];
    return kind === "class" || kind === "foreign";
  }

  private isProtocol(name: string): boolean {
    return this.input.catalog.descriptors[name]?.kind === "protocol";
  }

  /** Every protocol a type conforms to, those it inherits included. */
  conformsTo(name: string, seen = new Set<string>()): Set<string> {
    for (const p of [
      ...(this.input.conformances.get(name) ?? []),
      ...(this.input.catalog.refines[name] ?? []),
    ]) {
      if (seen.has(p)) continue;
      seen.add(p);
      this.conformsTo(p, seen);
    }
    return seen;
  }

  private type(name: string, module: string): string {
    const flat = this.flat(name);
    const leaf = name
      .split(".")
      .at(-1)!;
    const fields = name.startsWith("__C.") ? this.input.structFields(name) : null;
    const functions = this.input.catalog.functions[name] ?? {};
    const instance = this.instanceFunctions(name);
    const own = this.members(name, module, instance);
    // What Swift adds to one whose values are plain objects. What would change
    // the value is left out, as it would change a copy.
    const added = fields
      ? this.members(
          name,
          module,
          instance.map(([n, all]) => [n, all.filter((f) => f.self !== "address")]),
        )
      : "";
    const nested = (this.children.get(name) ?? []).sort();
    const lines: string[] = [];
    if (fields) {
      lines.push(
        `export interface ${flat} { ${fields.map((f) => `${f.name}: ${this.named(f.type, module, "in")};`).join(" ")} }`,
      );
      if (added !== "")
        lines.push(`export interface ${flat}$Members extends SwiftObject {${added}\n}`);
    } else {
      const bases = this.bases(name)
        .map((p) => this.conformance(name, p, module));
      // What the type declares, and that with all it conforms to.
      lines.push(
        `export interface ${flat}$${this.interfaceParameters(name)} extends SwiftObject${this.isObjC(name) ? ", ObjCObject" : ""} {${this.instanceOf(name, [name], module)}${this.heldBy(name, [name], module)}${this.carried(name, module)}${own}\n}`,
      );
      lines.push(
        `export interface ${flat}${this.interfaceParameters(name)} extends ${[`${flat}$${this.applied(name)}`, ...bases].join(", ")} {${this.combined(name, module)}\n}`,
      );
    }
    const statics = this.members(
      name,
      module,
      Object.entries(functions)
        .map(([n, f]) => [n, f.filter((x) => x.isStatic && !x.internal)]),
    );
    // What each type that conforms gets, and what this one gets that way.
    const given = this.givenStatics(name);
    if (given.length > 0)
      lines.push(
        `export interface ${flat}$Conformer${this.namesSelf(name) ? "<Self>" : ""} {${this.givenText(name, EACH_TYPE)}\n}`,
      );
    const inherited = this.isProtocol(name)
      ? []
      : [...this.conformsTo(name)]
          .filter((p) => p !== name && this.names.has(p) && this.givenStatics(p).length > 0)
          .sort()
          .map((p) =>
            this.reference(
              p,
              module,
              `$Conformer${this.namesSelf(p) ? `<${PRIMITIVES[name]?.out ?? flat}>` : ""}`,
            ),
          );
    const cases = (this.input.cases.get(name) ?? [])
      .filter((c) => !(c.name in functions))
      .map((c) => this.enumCase(c, name, module))
      .join("");
    const inner = nested
      .map((n) => {
        const child = n
          .split(".")
          .at(-1)!;
        return child in functions
          ? ""
          : `\n  readonly ${child}: ${this.reference(n, module)}$Static;`;
      })
      .join("");
    const metatype = this.isProtocol(name)
      ? ""
      : `extends SwiftMetatype<${PRIMITIVES[name]?.out ?? flat}> `;
    // Of a type whose values are JavaScript's own, none is an instance.
    const isOne =
      fields || name in PRIMITIVES
        ? ""
        : `\n  [Symbol.hasInstance](value: unknown): value is ${flat};`;
    lines.push(
      `export interface ${flat}$Own ${metatype}{${added === "" ? "" : `\n  readonly [members]: ${flat}$Members;`}${isOne}${statics}${this.constructors(name, module)}${cases}${inner}\n}`,
    );
    lines.push(`export type ${flat}$Static = ${[`${flat}$Own`, ...inherited].join(" & ")};`);
    if (nested.length > 0) {
      lines.push(
        `export namespace ${flat} {\n${nested.map((n) => `  export type ${n.split(".").at(-1)!}${this.parameters(n)} = ${this.reference(n, module)}${this.applied(n)};`).join("\n")}\n}`,
      );
    }
    if (name.split(".").length === 2 && IDENTIFIER.test(leaf)) {
      lines.push(
        `export const ${flat}: ${flat}$Static = typeObject<${flat}$Static>(${JSON.stringify(name)});`,
      );
    }
    return lines.join("\n");
  }

  /** What makes an object with `new`, as a class written in TypeScript does
   *  that extends this one. It gives an object, or throws. */
  private constructors(name: string, module: string): string {
    if (this.input.catalog.open[name] === undefined) return "";
    const made = (this.input.catalog.functions[name]?.init ?? []).filter(
      (f) => !f.internal && !f.async,
    );
    return (
      this.membersOf(name, module, [["init", made]])
        .flatMap(({ signatures }) => signatures)
        .map(
          ({ head, result }) =>
            `\n  new ${head}: ${result.endsWith(" | null") ? result.slice(0, -" | null".length) : result};`,
        )
        .join("")
    );
  }

  /** The classes that others inherit from. */
  private superclasses: ReadonlySet<string> | null = null;

  private isSuperclass(name: string): boolean {
    this.superclasses ??= new Set(
      [...this.input.conformances.values()].flatMap((all) =>
        [...all].filter((p) => !this.isProtocol(p)),
      ),
    );
    return this.superclasses.has(name);
  }

  private givenText(name: string, within = name): string {
    return this.text(
      this.membersOf(name, name.split(".")[0]!, this.givenStatics(name), "member", within),
    );
  }

  private readonly selfNamed = new Map<string, boolean>();

  /** Whether what a protocol gives each type mentions that type. */
  private namesSelf(name: string): boolean {
    let known = this.selfNamed.get(name);
    if (known === undefined)
      this.selfNamed.set(name, (known = this.givenText(name, EACH_TYPE) !== this.givenText(name)));
    return known;
  }

  /** The static members a protocol gives whatever conforms to it, or a class
   *  those that inherit from it. */
  private givenStatics(name: string): (readonly [string, readonly CatalogFunction[]])[] {
    if (!this.isProtocol(name) && !this.isSuperclass(name)) return [];
    const fixesSelf = (f: CatalogFunction): boolean =>
      this.isProtocol(name) &&
      f.requirements.some(
        (r) => r.k === "same" && (typeKey(r.type) === "T0_0" || typeKey(r.to) === "T0_0"),
      );
    return (
      Object.entries(this.input.catalog.functions[name] ?? {})
        .flatMap(([n, all]) => {
          const kept =
            n === "init"
              ? []
              : all.filter(
                  (f) =>
                    f.self === "metatype" &&
                    !f.internal &&
                    !fixesSelf(f) &&
                    !this.isEachTypesOwn(f, all),
                );
          return kept.length > 0 && IDENTIFIER.test(n) ? [[n, kept] as const] : [];
        })
    );
  }

  private enumCase(c: EnumCase, name: string, module: string): string {
    const self = this.reference(name, module);
    if (c.payload === null) return "";
    if (c.payload.length === 0) return `\n  readonly ${c.name}: ${self};`;
    try {
      const args = c.payload.map(
        (p, i) =>
          `${p.label || `value${i || ""}`}${p.default ? "?" : ""}: ${this.plain(p.type, module)}`,
      );
      const labelled = c.payload.every((p) => p.label !== "");
      return `\n  ${c.name}(${labelled ? `labels${c.payload.every((p) => p.default) ? "?" : ""}: { ${args.join("; ")} }` : args.join(", ")}): ${self};`;
    } catch (e) {
      if (e instanceof Unsupported) return "";
      throw e;
    }
  }

  /** What each case carries, for `caseOf`. */
  private carried(name: string, module: string): string {
    const all = this.input.cases.get(name) ?? [];
    if (all.length === 0) return "";
    const own = this.kept(name);
    // Two cases can differ in their labels alone.
    const by = Map.groupBy(all, (c) => c.name);
    const each = [...by].map(
      ([n, same]) =>
        `readonly ${n}: ${[
          ...new Set(
            same.map(({ payload }) => {
              if (payload === null) return "unknown";
              if (payload.length === 0) return "undefined";
              const result: SwiftType =
                payload.length === 1
                  ? payload[0]!.type
                  : { k: "tuple", elements: payload.map((p) => p.type) };
              return (
                this.result({ ...NO_FUNCTION, result }, module, {
                  fn: NO_FUNCTION,
                  generics: new Map(),
                  own,
                }) ?? "unknown"
              );
            }),
          ),
        ].join(" | ")}`,
    );
    return `\n  readonly [cases]: { ${each.join("; ")} };`;
  }

  /** A type outside any function: nothing in it can be generic. */
  private plain(type: SwiftType, module: string): string {
    return this.in(type, module, { fn: NO_FUNCTION, generics: new Map() });
  }

  private functions(module: string, from: string): string {
    return (
      Object.entries(this.input.catalog.functions[module] ?? {})
        .filter(([n]) => IDENTIFIER.test(n) && !this.names.has(`${module}.${n}`))
        .map(([n, overloads]) => {
          const text = this.members(
            module,
            from,
            [[n, overloads.filter((f) => !f.internal)]],
            "call",
          );
          return text
            ? `export const ${n}: {${text}\n} = typeObject<{ readonly ${n}: never }>(${JSON.stringify(module)}).${n};`
            : "";
        })
        .filter((l) => l !== "")
        .join("\n")
    );
  }

  // ── Members ───────────────────────────────────────────────────

  /** Whether each conforming type says what it is, `var body: Body`: only the
   *  type's own declaration can name it. The same goes for what a protocol
   *  gives some of those types instead, as `ViewModifier` does the `body` of
   *  one without any. */
  private isEachTypesOwn(fn: CatalogFunction, overloads: readonly CatalogFunction[]): boolean {
    return overloads.some(
      (f) =>
        f.requirement === true &&
        isSpelledAs(f, fn) &&
        f.result.k === "member" &&
        f.result.base.k === "param" &&
        f.result.base.depth === 0,
    );
  }

  /** The names of plain values among the properties of the protocols that refine
   *  each: `Collection.count` for `Sequence.count(where:)`. A function so named
   *  is `$name`, or every type of both would have two members of one name. */
  private readonly plainNames = new Map<string, Set<string>>();

  private findPlainNames(): void {
    for (const [context, functions] of Object.entries(this.input.catalog.functions)) {
      if (!this.isProtocol(context)) continue;
      const protocols = this.conformsTo(context);
      for (const [name, all] of Object.entries(functions)) {
        const getter = all.find((f) => f.kind === "getter" && !f.internal && !f.isStatic);
        if (!getter || !isPlainResult(getter.result)) continue;
        for (const p of protocols)
          this.plainNames.set(p, (this.plainNames.get(p) ?? new Set()).add(name));
      }
    }
  }

  private members(
    context: string,
    module: string,
    entries: readonly (readonly [string, readonly CatalogFunction[]])[],
    as: "call" | "member" = "member",
  ): string {
    return this.text(this.membersOf(context, module, entries, as));
  }

  private text(members: readonly Member[]): string {
    return (
      members
        .flatMap(({ name, value, setter, signatures }) => {
          if (value === undefined) return signatures.map((s) => `\n  ${name}${write(s)};`);
          const type =
            signatures.length > 0
              ? `${this.grouped(value, true)} & { ${signatures.map(write).join("; ")} }`
              : value;
          return [
            setter === undefined
              ? `\n  readonly ${name}: ${type};`
              : `\n  get ${name}(): ${type}; set ${name}(value: ${setter});`,
          ];
        })
        .join("")
    );
  }

  /** The members that functions of a type are, in the terms of `within`, which
   *  conforms to it, or its own. */
  private membersOf(
    context: string,
    module: string,
    entries: readonly (readonly [string, readonly CatalogFunction[]])[],
    as: "call" | "member" = "member",
    within = context,
  ): Member[] {
    const out: Member[] = [];
    for (const [name, all] of [...entries].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!IDENTIFIER.test(name) || all.length === 0) continue;
      const title = name === "init" || as === "call" ? "" : name;
      const ranked = [...all].sort(
        (a, b) =>
          Number(a.disfavored ?? false) - Number(b.disfavored ?? false) ||
          Number(a.deprecated ?? false) - Number(b.deprecated ?? false),
      );
      const getters = ranked.filter((f) => f.kind === "getter");
      const signatures = distinct(
        byArity(ranked.filter((f) => f.kind === "function")).flatMap((f) =>
          this.signatures(f, module, within),
        ),
      );
      const types = new Set(
        getters.flatMap((f) => {
          const t = this.result(f, module, {
            fn: f,
            generics: new Map(),
            own: this.scopeOf(f, module, within),
          });
          return t === null ? [] : [t];
        }),
      );
      if (types.size > 0) {
        // Both a property and a function: one value that can be called, or a
        // plain value and `$name` (see `named` in swiftui/swift.ts).
        const plain = isPlainResult(getters[0]!.result);
        const setter =
          as === "member"
            ? this.setterType(context, name, ranked[0]!.isStatic ?? false, module)
            : null;
        out.push({
          name,
          value: [...types].join(" | "),
          setter: setter ?? undefined,
          signatures: plain ? [] : signatures,
        });
        if (plain && signatures.length > 0) out.push({ name: `$${name}`, signatures });
        continue;
      }
      const hidden =
        as === "member" &&
        title !== "" &&
        !ranked[0]!.isStatic &&
        this.plainNames
          .get(context)
          ?.has(name)
          ? "$"
          : "";
      if (signatures.length > 0) out.push({ name: `${hidden}${title}`, signatures });
    }
    return out;
  }

  /** What may be assigned to a property, or null if nothing can. */
  private setterType(
    context: string,
    name: string,
    isStatic: boolean,
    module: string,
  ): string | null {
    const setters = (this.input.catalog.functions[context]?.[`${name}=`] ?? []).filter(
      (f) => !f.internal && (f.isStatic ?? false) === isStatic,
    );
    if (setters.length === 0) return null;
    try {
      return [
        ...new Set(
          setters.map((f) => this.in(f.params[0]!.type, module, { fn: f, generics: new Map() })),
        ),
      ].join(" | ");
    } catch (e) {
      if (e instanceof Unsupported) return null;
      throw e;
    }
  }

  private result(fn: CatalogFunction, module: string, scope: Scope): string | null {
    try {
      const result = this.out(fn.result, module, scope);
      return fn.async ? `Promise<${result}>` : result;
    } catch (e) {
      if (e instanceof Unsupported) return null;
      throw e;
    }
  }

  /** Every way of writing the arguments of one function. */
  private signatures(fn: CatalogFunction, module: string, within: string): Signature[] {
    const own = this.scopeOf(fn, module, within);
    const shown = this.shown(fn);
    const written = this.written({ fn, generics: shown, own }, module);
    // What could not be written out may have left a parameter with one use.
    const used = [...shown.entries()].filter(([key, name]) =>
      written.some(
        (s) =>
          (write(s)
            .slice(s.head.indexOf("("))
            .match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0) >
          (this.onlyReceived(fn)
            .has(key)
            ? 0
            : 1),
      ),
    );
    return used.length === shown.size
      ? written
      : this.written({ fn, generics: new Map(used), own }, module);
  }

  private written(scope: Scope, module: string): Signature[] {
    const { fn } = scope;
    const received = this.onlyReceived(fn);
    const declared = [...scope.generics].map(([key, name]) => {
      const constraint = this.constraint(key, module, scope);
      const [depth, index] = key
        .slice(1)
        .split("_")
        .map(Number);
      const otherwise = received.has(key)
        ? ` = ${this.out({ k: "param", depth: depth!, index: index! }, module, { fn, generics: new Map() })}`
        : "";
      return {
        name,
        text: `${constraint === "unknown" ? name : `${name} extends ${constraint}`}${otherwise}`,
      };
    });
    const result = this.result(fn, module, { ...scope, received: true });
    if (result === null) return [];

    const args: { param: CatalogParam; type: string }[] = [];
    for (const param of fn.params) {
      try {
        args.push({ param, type: this.in(param.type, module, scope) });
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        if (!param.default) return [];
      }
    }
    // Those with a default have to come last.
    declared.sort((a, b) => Number(a.text.includes(" = ")) - Number(b.text.includes(" = ")));
    // A form that leaves an argument out may leave a parameter without a use.
    const form = (list: readonly string[]): Signature => {
      const written = `(${list.join(", ")}): ${result}`;
      const uses = (name: string, text: string): boolean => new RegExp(`\\b${name}\\b`).test(text);
      let kept = declared;
      for (let before = -1; before !== kept.length;) {
        before = kept.length;
        kept = kept.filter(
          (p) => uses(p.name, written) || kept.some((o) => o !== p && uses(p.name, o.text)),
        );
      }
      return {
        head: `${kept.length > 0 ? `<${kept.map((p) => p.text).join(", ")}>` : ""}(${list.join(", ")})`,
        result,
      };
    };
    // `T...` is the rest of the arguments where nothing but labels follows it.
    const rest = args.at(-1);
    if (
      rest &&
      isVariadic(rest.param.type) &&
      rest.param.label === "" &&
      args
        .slice(0, -1)
        .every((a) => a.param.label === "" && !a.param.default)
    ) {
      const before = args
        .slice(0, -1)
        .map((a, i) => `arg${i || ""}: ${a.type}`);
      const element = this.grouped(this.in(rest.param.type.args![0]!, module, scope), true);
      return [form([...before, `...args: ${element}[]`])];
    }
    return (
      this.arrangements(args)
        .map(form)
    );
  }

  private arrangements(args: readonly { param: CatalogParam; type: string }[]): string[][] {
    const closure = (p: CatalogParam): boolean =>
      p.type.k === "function" || (p.type.k === "nominal" && p.type.args?.[0]?.k === "function");
    const open = args.filter((a) => closure(a.param));
    const trailing = open.filter(
      (a, n) =>
        a.param.label !== "" &&
        open
          .slice(n + 1)
          .every((b) => b.param.default),
    );
    const out: string[][] = [];
    for (const last of [null, ...trailing]) {
      const list: Argument[] = [];
      const labelled = args.filter((a) => a.param.label !== "" && a !== last);
      let placed = labelled.length === 0;
      const labels: Argument = {
        text: `{ ${labelled.map((a) => `${a.param.label}${a.param.default ? "?" : ""}: ${a.type}${a.param.default ? " | undefined" : ""}`).join("; ")} }`,
        optional: labelled.every((a) => a.param.default !== undefined),
      };
      for (const a of args) {
        if (a === last) continue;
        if (a.param.label === "")
          list.push({ text: a.type, optional: a.param.default !== undefined });
        else if (!placed) {
          placed = true;
          list.push(labels);
        }
      }
      if (last) list.push({ text: last.type, optional: last.param.default !== undefined });
      out.push(...this.optionalForms(list));
    }
    return out.map((list) =>
      list.map((text, i) =>
        text.replace(
          "\0",
          `${text.includes("{ ") && text.startsWith("\0?: {") ? "labels" : "arg"}${i || ""}`,
        ),
      ),
    );
  }

  /** TypeScript's optional arguments must come last; others are left out in
   *  an overload of their own. */
  private optionalForms(list: readonly Argument[]): string[][] {
    const lastRequired = list.findLastIndex((a) => !a.optional);
    let forms: string[][] = [[]];
    list.forEach((a, i) => {
      if (i > lastRequired) forms = forms.map((f) => [...f, `\0?: ${a.text}`]);
      else if (a.optional) forms = forms.flatMap((f) => [[...f, `\0: ${a.text}`], f]);
      else forms = forms.map((f) => [...f, `\0: ${a.text}`]);
    });
    // The labels, or a closure, may also come where the last unlabelled
    // arguments were left out.
    const labels = list.findIndex((a) => a.text.startsWith("{ ") || a.text.includes("=>"));
    return labels > lastRequired + 1
      ? [
          ...forms,
          ...this.optionalForms([...list.slice(0, lastRequired + 1), ...list.slice(labels)]),
        ]
      : forms;
  }

  // ── Generic parameters ────────────────────────────────────────

  /** What the parameters of the type a function is called on are called, or are
   *  in a type that conforms to it. A static member is called on no value, so
   *  they are its own. */
  private scopeOf(
    fn: CatalogFunction,
    module: string,
    within: string,
  ): ReadonlyMap<string, string> {
    if (within === EACH_TYPE)
      return this.isProtocol(fn.context) ? new Map([["T0_0", "Self"]]) : new Map();
    if (
      fn.isStatic ||
      fn.self === "metatype" ||
      !(this.isProtocol(fn.context) || fn.context in this.input.kept.parameters)
    )
      return new Map();
    const kept = this.kept(fn.context);
    if (within === fn.context || kept.size === 0 || !this.names.has(within)) return kept;
    const args = this.conformanceArguments(within, fn.context, module);
    return new Map([...kept.keys()].map((key, i) => [key, args[i]!]));
  }

  /** Whether a parameter is of the type a function is called on. */
  private isOwn(key: string, fn: CatalogFunction): boolean {
    if (this.isProtocol(fn.context)) return key === "T0_0";
    return (
      !fn.isStatic &&
      fn.self !== "metatype" &&
      Number(/^T(\d+)_/.exec(key)![1]) <
        (this.input.kept.parameters[fn.context]?.depths.length ?? 0)
    );
  }

  /** The associated type that a parameter is said to be, `Phase` where
   *  `Phases.Element == Phase`. */
  private aliasOf(key: string, fn: CatalogFunction): (SwiftType & { k: "member" }) | null {
    for (const r of fn.requirements) {
      if (r.k !== "same") continue;
      for (const [a, b] of [
        [r.type, r.to],
        [r.to, r.type],
      ] as const) {
        if (
          a.k === "param" &&
          typeKey(a) === key &&
          b.k === "member" &&
          b.protocol &&
          rootOf(b) !== key
        )
          return b;
      }
    }
    return null;
  }

  /** What an associated type is one of, as TypeScript has it. */
  private holder(type: SwiftType, module: string, scope: Scope): string | null {
    if (type.k === "param") {
      const key = typeKey(type);
      const name = scope.generics.get(key) ?? scope.own?.get(key);
      if (name !== undefined) return name;
      const alias = this.aliasOf(key, scope.fn);
      return alias && this.memberOf(alias, module, scope);
    }
    if (type.k === "member") return this.memberOf(type, module, scope);
    return type.k === "nominal" ? this.out(type, module, scope) : null;
  }

  private isSelf(type: SwiftType, { fn, own }: Scope): boolean {
    return (
      own !== undefined &&
      own.size > 0 &&
      type.k === "param" &&
      typeKey(type) === "T0_0" &&
      this.isProtocol(fn.context)
    );
  }

  private memberOf(
    type: SwiftType & { k: "member" },
    module: string,
    scope: Scope,
    otherwise = "unknown",
  ): string | null {
    const key = associatedKey(type);
    if (key === null || !this.input.kept.associated.includes(key)) return null;
    if (this.isSelf(type.base, scope)) return scope.own!.get(key) ?? null;
    const of = this.holder(type.base, module, scope);
    return of === null
      ? null
      : `Of<${of}, ${JSON.stringify(key)}${otherwise === "unknown" ? "" : `, ${otherwise}`}>`;
  }

  /** The arguments of a generic type, of those it has here. */
  private arguments(type: SwiftType & { k: "nominal" }, module: string, scope: Scope): string {
    const kept = this.input.kept.parameters[type.name]?.kept ?? [];
    if (kept.length === 0 || !type.args) return "";
    const all = kept.map((i) => {
      const a = type.args![i]!;
      const own = scope.own?.get(typeKey(a));
      if (own !== undefined) return own;
      if (this.isSelf(a, scope))
        return `${this.reference(scope.fn.context, module)}${this.withArguments([...scope.own!.values()])}`;
      return this.result({ ...scope.fn, async: undefined, result: a }, module, scope) ?? "unknown";
    });
    return this.withArguments(all);
  }

  /** Parameters an argument shows and a closure or the result then uses, and
   *  those only a closure is given, which its own annotation can say. */
  private shown(fn: CatalogFunction): Map<string, string> {
    const { inputs, outputs } = this.uses(fn);
    const received = this.onlyReceived(fn);
    const keys = [...new Set([...inputs, ...received])]
      .filter((k) => outputs.has(k) && !this.isOwn(k, fn))
      .sort();
    return new Map(keys.map((k, i) => [k, keys.length === 1 ? "T" : `T${i}`]));
  }

  private onlyReceived(fn: CatalogFunction): Set<string> {
    const { inputs, received } = this.uses(fn);
    return new Set([...received].filter((k) => !inputs.has(k) && !this.isOwn(k, fn)));
  }

  /** Where a function's own parameters are used: in what it is given, in what
   *  it gives, and in what it gives to closures. */
  private uses(fn: CatalogFunction): {
    inputs: Set<string>;
    outputs: Set<string>;
    received: Set<string>;
  } {
    const inputs = new Set<string>();
    const outputs = new Set<string>();
    // Those of a type that does not show them, `CheckedContinuation<T, E>` or
    // `WritableKeyPath<Root, V>`: whoever calls can still say what they are.
    const unseen = new Set<string>();
    // What the parameter of an associated type is has to be known to say what
    // that is.
    const roots = new Set<string>();
    const visit = (t: SwiftType, into: Set<string>): void => {
      if (t.k === "param") {
        into.add(typeKey(t));
        const alias = into === outputs ? this.aliasOf(typeKey(t), fn) : null;
        if (alias) roots.add(rootOf(alias) ?? "");
      } else if (t.k === "member") roots.add(rootOf(t) ?? "");
      else if (t.k === "nominal") {
        const kept =
          t.name === "Swift.Optional" ? [0] : (this.input.kept.parameters[t.name]?.kept ?? []);
        (t.args ?? []).forEach((a, i) => visit(a, kept.includes(i) ? into : unseen));
      } else if (t.k === "metatype" || t.k === "inout") visit(t.of, into);
      else if (t.k === "function") {
        for (const p of t.params)
          visit(p, into === inputs ? outputs : into === outputs ? inputs : into);
        visit(t.result, into);
      }
    };
    for (const p of fn.params) visit(p.type, inputs);
    // One that is an associated type of an argument need not be said.
    for (const key of outputs) {
      const alias = inputs.has(key) ? null : this.aliasOf(key, fn);
      if (alias && inputs.has(rootOf(alias) ?? "")) outputs.delete(key);
    }
    const received = new Set([...outputs, ...unseen]);
    if (fn.result.k === "param" || fn.result.k === "nominal" || fn.result.k === "member")
      visit(fn.result, outputs);
    for (const root of roots) if (inputs.has(root)) outputs.add(root);
    return { inputs, outputs, received };
  }

  private protocolsOf(key: string, fn: CatalogFunction): string[] {
    return fn.requirements.flatMap((r) =>
      r.k === "conforms" && typeKey(r.type) === key && this.names.has(r.protocol)
        ? [r.protocol]
        : [],
    );
  }

  /** What may be passed where a type conforms to these protocols. */
  private constraint(key: string, module: string, { fn }: Scope): string {
    const same = fn.requirements.find(
      (r) => r.k === "same" && typeKey(r.type) === key && r.to.k === "nominal",
    );
    if (same?.k === "same") return this.in(same.to, module, { fn, generics: new Map() });
    const superclass = fn.requirements.find((r) => r.k === "superclass" && typeKey(r.type) === key);
    if (superclass?.k === "superclass")
      return this.in(superclass.to, module, { fn, generics: new Map() });
    const protocols = this.protocolsOf(key, fn);
    if (protocols.length === 0) return "unknown";
    return this.conforming(protocols, module);
  }

  private conforming(protocols: readonly string[], module: string): string {
    const all = (known: ReadonlySet<string>): boolean => protocols.every((p) => known.has(p));
    if (all(new Set(OBJECT_PROTOCOLS))) return "string | number | bigint | boolean | object";
    return [
      protocols
        .map((p) => this.reference(p, module))
        .join(" & "),
      ...(protocols.every((p) => p === "Observation.Observable") ? ["Model"] : []),
      ...(all(this.conformsTo("Swift.Array")) ? ["readonly unknown[]"] : []),
      ...NATURAL.flatMap(([swift, script]) => (all(this.conformsTo(swift)) ? [script] : [])),
    ].join(" | ");
  }

  /** What a value is that conforms to all of these: a Swift value, or what a
   *  string, a number and their like come back as, where those do. */
  private conformed(protocols: readonly string[], module: string): string {
    if (protocols.length === 0) return "";
    const converted = Object.entries(PRIMITIVES)
      .filter(([name]) =>
        protocols.every((p) =>
          this.conformsTo(name)
            .has(p),
        ),
      )
      .flatMap(([, { out }]) => (out === "SwiftObject" ? [] : out.split(" | ")));
    return [
      protocols
        .map((p) => this.reference(p, module))
        .join(" & "),
      ...new Set(converted),
    ].join(" | ");
  }

  // ── Uses of types ─────────────────────────────────────────────

  private named(name: string, module: string, way: "in" | "out"): string {
    const primitive = PRIMITIVES[name];
    if (primitive) return primitive[way];
    if (way === "in" && this.isObjC(name)) return "ObjCObject";
    if (!this.names.has(name)) {
      const fields = name.startsWith("__C.") ? this.input.structFields(name) : null;
      return fields
        ? `{ ${fields.map((f) => `${f.name}: ${this.named(f.type, module, way)}`).join("; ")} }`
        : "SwiftObject";
    }
    return this.reference(name, module);
  }

  /** What may be passed for a type. */
  private in(type: SwiftType, module: string, scope: Scope): string {
    switch (type.k) {
      case "param":
      case "member": {
        const key = typeKey(type);
        const shown = scope.generics.get(key);
        if (shown) return shown;
        const held =
          type.k === "member" && scope.generics.has(rootOf(type) ?? "")
            ? this.memberOf(type, module, scope)
            : null;
        return held === null ? this.constraint(key, module, scope) : `Taken<${held}>`;
      }
      case "existential":
        if (type.superclass) return this.in(type.superclass, module, scope);
        return type.protocols.length === 0
          ? "unknown"
          : this.conforming(
              type.protocols.filter((p) => this.names.has(p)),
              module,
            ) || "unknown";
      case "metatype":
        return `Metatype<${this.out(type.of, module, scope)}>`;
      case "inout": {
        const of = this.out(type.of, module, scope);
        return `Bound<${of}> | ${this.grouped(of)}`;
      }
      case "function": {
        const given = this.closureResult(type.result, module, scope);
        const result = type.async ? `${given} | Promise<${given}>` : given;
        const received = { ...scope, received: true };
        const params = type.params.map(
          (p, i) => `value${i || ""}: ${this.given(p, module, received)}`,
        );
        const closure = `(${params.join(", ")}) => ${result}`;
        return type.autoclosure ? `${result} | (${closure})` : closure;
      }
      case "tuple":
        return `Readonly<[${type.elements.map((e) => this.in(e, module, scope)).join(", ")}]>`;
      case "nominal":
        break;
      default:
        throw new Unsupported(type.k);
    }
    const inner = type.args?.[0];
    const own = this.named(type.name, module, "in");
    switch (type.name) {
      case "Swift.Optional":
        return `${this.grouped(this.in(inner!, module, scope))} | null`;
      case "Swift.Array":
      case "Swift.Set": {
        const element = this.in(inner!, module, scope);
        const several = `readonly ${this.grouped(element, true)}[]`;
        return type.variadic ? `${element} | ${several}` : `${several} | ${own}`;
      }
      case "SwiftUI.Binding":
        return `Bound<${this.held(inner!, module, scope)}>`;
      default:
        break;
    }
    const forms = [own];
    if (own !== "string" && this.isStringLiteral(type.name)) forms.push("string");
    if (
      this.conformsTo(type.name)
        .has("Swift.OptionSet")
    )
      forms.push(`readonly ${own}[]`);
    if (type.name === "Swift.Range" || type.name === "Swift.ClosedRange") {
      const bound = this.in(inner!, module, scope);
      forms.push(`{ readonly lowerBound: ${bound}; readonly upperBound: ${bound} }`);
    }
    return forms.join(" | ");
  }

  /** What a binding holds: read and written, so any value that would do. */
  private held(type: SwiftType, module: string, scope: Scope): string {
    if (type.k === "param" || type.k === "member") return this.in(type, module, scope);
    if (type.k === "nominal" && type.name === "Swift.Optional")
      return `${this.grouped(this.held(type.args![0]!, module, scope))} | null`;
    return this.out(type, module, scope);
  }

  private grouped(text: string, array = false): string {
    return text.includes("=>") || (array && /[|&]/.test(text)) ? `(${text})` : text;
  }

  private closureResult(type: SwiftType, module: string, scope: Scope): string {
    if (type.k === "tuple" && type.elements.length === 0) return "void";
    const text = this.in(type, module, scope);
    const isContent =
      type.k === "param" &&
      this.protocolsOf(typeKey(type), scope.fn)
        .some((p) => p in this.input.catalog.blocks);
    return isContent ? `Content<${text}>` : this.grouped(text);
  }

  private isStringLiteral(name: string): boolean {
    return (
      this.input.catalog.functions[name]?.init?.some(
        (f) =>
          f.params.length === 1 &&
          /^(?:stringLiteral|extendedGraphemeClusterLiteral)$/.test(f.params[0]!.label),
      ) ?? false
    );
  }

  /** Whether a parameter can be a string, number or boolean of TypeScript's:
   *  it may take `T` to be the very value passed, or a `bigint`, which Swift
   *  gives back as a number where it fits. */
  private takesLiterals(key: string, module: string, scope: Scope): boolean {
    if (
      this.onlyReceived(scope.fn)
        .has(key)
    )
      return false;
    const constraint = this.constraint(key, module, scope)
      .split(" | ");
    return (
      constraint.includes("unknown") || NATURAL.some(([, script]) => constraint.includes(script))
    );
  }

  /** What a closure is given for a parameter. */
  private given(type: SwiftType, module: string, scope: Scope): string {
    if (type.k === "inout") return `Inout<${this.out(type.of, module, scope)}>`;
    const inner = type.k === "nominal" && type.name === "Swift.Optional" ? type.args![0]! : type;
    if (inner.k !== "function") return this.out(type, module, scope);
    const result = this.out(inner.result, module, scope);
    const params = inner.params.map((p, i) => `value${i || ""}: ${this.in(p, module, scope)}`);
    const closure = `(${params.join(", ")}) => ${inner.async ? `Promise<${result}>` : result}`;
    return inner === type ? closure : `(${closure}) | null`;
  }

  /** What TypeScript sees of a value of a type. */
  private out(type: SwiftType, module: string, scope: Scope): string {
    switch (type.k) {
      case "param":
      case "member": {
        const key = typeKey(type);
        const shown = scope.generics.get(key);
        if (shown)
          return scope.received && this.takesLiterals(key, module, scope)
            ? `Widened<${shown}>`
            : shown;
        const same = scope.fn.requirements.find(
          (r) => r.k === "same" && typeKey(r.type) === typeKey(type) && r.to.k === "nominal",
        );
        if (same?.k === "same") return this.out(same.to, module, { ...scope, generics: new Map() });
        const own = scope.own?.get(typeKey(type));
        if (own !== undefined) return own;
        const superclass = scope.fn.requirements.find(
          (r) => r.k === "superclass" && typeKey(r.type) === key,
        );
        const protocols = this.protocolsOf(key, scope.fn);
        const otherwise =
          superclass?.k === "superclass"
            ? [
                this.out(superclass.to, module, { ...scope, generics: new Map() }),
                ...protocols.map((p) => this.reference(p, module)),
              ].join(" & ")
            : this.conformed(protocols, module) || "unknown";
        const held = type.k === "member" ? type : this.aliasOf(typeKey(type), scope.fn);
        return (held && this.memberOf(held, module, scope, otherwise)) ?? otherwise;
      }
      case "opaque":
      case "existential": {
        if (type.k === "opaque" && type.type) return this.out(type.type, module, scope);
        if (type.k === "existential" && type.superclass)
          return this.out(type.superclass, module, scope);
        return (
          this.conformed(
            (type.protocols ?? []).filter((p) => this.names.has(p)),
            module,
          ) || (type.k === "opaque" ? "SwiftObject" : "unknown")
        );
      }
      case "tuple":
        return type.elements.length === 0
          ? "void"
          : `[${type.elements.map((e) => this.out(e, module, scope)).join(", ")}]`;
      case "self":
        return "this";
      case "nominal":
        if (type.name === "Swift.Optional")
          return `${this.grouped(this.out(type.args![0]!, module, scope))} | null`;
        return `${this.named(type.name, module, "out")}${type.name in PRIMITIVES ? "" : this.arguments(type, module, scope)}`;
      default:
        throw new Unsupported(type.k);
    }
  }
}
