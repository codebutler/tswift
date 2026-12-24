/**
 * The functions a framework exports, joined to their declarations.
 *
 * The SDK ships two halves. A `.tbd` lists every exported symbol, and
 * demangling one gives its exact labels, types and generic signature. The
 * `.swiftinterface` declares the same function with what a symbol leaves out:
 * default arguments, isolation, availability. The compiler gives a declaration
 * its symbol, so joining them needs no name mangling.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { developerTool } from "./developer-tools";
import { getActiveSDKPath, ownLibraries } from "./sdk";
import {
  child,
  nominalName,
  parametersFromTree,
  parseTrees,
  requirementFromTree,
  takesOwnership,
  typeFromTree,
  typeKey,
  UnsupportedType,
  VOID,
  type Requirement,
  type SwiftType,
  type TreeNode,
} from "./swift-type";

/** An exported function, as its symbol describes it. */
export interface FunctionSymbol {
  readonly symbol: string;
  /** Qualified name of the type or protocol it is a member of; the module for a
   *  free function. */
  readonly context: string;
  /** The module that declares it, which for an extension's member need not be
   *  the type's. */
  readonly module: string;
  readonly kind: "function" | "getter" | "setter";
  /** What assigns a subscript. The first parameter is what it assigns. */
  readonly assigns?: true;
  readonly isStatic: boolean;
  readonly name: string;
  readonly throws: boolean;
  /** What it throws, `throws(E)`, when not any error. */
  readonly thrown?: SwiftType;
  readonly async?: true;
  /** One per parameter; "" for `_`. */
  readonly labels: readonly string[];
  readonly params: readonly SwiftType[];
  /** Whether it takes ownership of each argument. */
  readonly consumes: readonly boolean[];
  readonly result: SwiftType;
  /** Generic parameters declared by the function itself. */
  readonly generics: number;
  /** What the symbol says a call must satisfy: its extension's requirements,
   *  then its own. Those of the extended type itself are left out. */
  readonly requirements: readonly Requirement[];
  /** A protocol's requirement: the symbol finds the implementation a value's
   *  type has. */
  readonly requirement?: true;
  /** A method that a subclass can override: the symbol finds the one an object
   *  has. It is how Swift calls one of another library's
   *  (`shouldUseDispatchThunk`, lib/IRGen/IRGenSIL.cpp:8703), and often the
   *  only symbol there is. */
  readonly overridable?: true;
  /** The symbol of the function itself, where `symbol` leads to it. */
  readonly body?: string;
  /** The macOS version it needs, where its declaration does not say. */
  readonly introduced?: string;
  /** Requirements of the extension it is declared in. */
  readonly extensionRequirements: readonly Requirement[];
  /** The symbol that says which type a getter's `some P` is. A function's own
   *  is its symbol and `QOMQ`, but this one is named after the property. */
  readonly descriptor?: string;
}

export interface CatalogSkip {
  readonly name: string;
  readonly reason: string;
  /** Of an override: its symbol, and those of what it overrides. It is only
   *  left out if none of those can be called. */
  readonly override?: { readonly symbol: string; readonly of: readonly string[] } | undefined;
}

/** Symbols listed in a framework's `.tbd`. `$ld$…` entries are linker
 *  directives that embed a symbol, not symbols. */
export function exportedSymbols(tbdPath: string): string[] {
  const out = new Set<string>();
  for (const m of readFileSync(tbdPath, "utf8").matchAll(/(?<=[[,\s'"])_(\$s[\w$]+)(?=[\],\s'"])/g))
    out.add(m[1]!);
  return [...out];
}

export function frameworkTbd(framework: string): string {
  const path = join(
    getActiveSDKPath(),
    "System/Library/Frameworks",
    `${framework}.framework`,
    `${framework}.tbd`,
  );
  if (!existsSync(path)) throw new Error(`no symbol list for ${framework} at ${dirname(path)}`);
  return path;
}

/** Libraries that can export a module's descriptors. The standard library is
 *  split into several, all of whose types are in module `Swift`. */
export function librariesOf(
  module: string,
): { readonly library: string; readonly symbols: () => string[] }[] {
  const own = ownLibraries.get(module);
  if (own) return [{ library: module, symbols: () => dylibSymbols(own.dylib) }];
  const sdk = getActiveSDKPath();
  const swift = (name: string): { library: string; tbd: string } => ({
    library: `+${name}`,
    tbd: join(sdk, "usr/lib/swift", `libswift${name}.tbd`),
  });
  const candidates =
    module === "Swift"
      ? ["Core", "_Concurrency", "_StringProcessing"].map(swift)
      : [
          {
            library: module,
            tbd: join(sdk, "System/Library/Frameworks", `${module}.framework`, `${module}.tbd`),
          },
          swift(module),
        ];
  return (
    candidates
      .filter((c) => existsSync(c.tbd))
      .map(({ library, tbd }) => ({ library, symbols: () => exportedSymbols(tbd) }))
  );
}

/** The Swift symbols a dylib exports. */
export function dylibSymbols(path: string): string[] {
  const run = spawnSync(developerTool("nm"), ["-gUj", path], {
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (run.status !== 0) throw new Error(`nm failed: ${run.stderr || run.error?.message}`);
  return [
    ...new Set(
      run.stdout
        .split("\n")
        .flatMap((l) => (l.startsWith("_$s") ? [l.slice(1)] : [])),
    ),
  ];
}

export function demangleTrees(symbols: readonly string[]): TreeNode[] {
  if (symbols.length === 0) return [];
  const run = spawnSync(developerTool("swift-demangle"), ["-tree-only"], {
    input: symbols.join("\n"),
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (run.status !== 0)
    throw new Error(`swift-demangle failed: ${run.stderr || run.error?.message}`);
  const trees = parseTrees(run.stdout);
  if (trees.length !== symbols.length) {
    throw new Error(`swift-demangle printed ${trees.length} trees for ${symbols.length} symbols`);
  }
  return trees;
}

/** The module whose source a context is in: an extension's own, not that of the
 *  type it extends. */
function declaringModule(context: TreeNode): string {
  return context.kind === "Module" ? context.text! : declaringModule(context.children[0]!);
}

/** Whether what is passed is a closure that cannot escape. One is only lent, to
 *  an initializer too, unless declared otherwise ("Nonescaping closures can only
 *  be borrowed", lib/SIL/IR/SILFunctionType.cpp:1509). */
function isLent(type: SwiftType): boolean {
  return type.k === "function" && type.escaping === false;
}

/** What a subscript's getter and setter are called. */
export const SUBSCRIPT = { getter: "subscript", setter: "setSubscript" } as const;

/** The function, initializer or accessor a tree describes, or null if it
 *  describes something else. An initializer is a static `init`, and a
 *  subscript's accessors are functions. */
export function functionFromTree(symbol: string, tree: TreeNode): FunctionSymbol | null {
  let node = tree.children[0]!;
  if (tree.children.length !== 1) return null;
  const isThunk = node.kind === "DispatchThunk";
  if (isThunk) node = node.children[0]!;
  let isStatic = node.kind === "Static";
  if (isStatic) node = node.children[0]!;
  const of = node.children[0]?.kind;
  const accessor =
    of !== "Variable" && of !== "Subscript"
      ? null
      : node.kind === "Getter"
        ? "getter"
        : node.kind === "Setter"
          ? "setter"
          : null;
  if (accessor) node = node.children[0]!;
  const isInit = node.kind === "Allocator";
  if (!accessor && !isInit && node.kind !== "Function") return null;
  isStatic ||= isInit;
  const context = node.children[0]!;
  // `Tool()` makes a `Tool`, whatever inherits from it.
  if (isThunk && isInit && context.kind !== "Protocol") return null;
  const name = isInit
    ? "init"
    : accessor && of === "Subscript"
      ? SUBSCRIPT[accessor]
      : node.children[1]!.kind === "Identifier"
        ? node.children[1]!.text!
        : null;
  if (name === null) return null;

  let type = child(node, "Type")!.children[0]!;
  let signature: TreeNode | undefined;
  if (type.kind === "DependentGenericType") {
    signature = type.children[0]!;
    type = type.children[1]!.children[0]!;
  }
  const extension =
    context.kind === "Extension" ? child(context, "DependentGenericSignature") : undefined;
  const requirements = (of: TreeNode | undefined): Requirement[] =>
    (of?.children ?? [])
      .map(requirementFromTree)
      .filter((r) => r !== null);
  const fn = typeFromTree(type);
  const counts =
    signature?.children
      .filter((c) => c.kind === "DependentGenericParamCount")
      .map((c) => c.index!) ?? [];
  const shared = {
    symbol,
    isStatic,
    name,
    context: nominalName(context),
    module: declaringModule(context),
    generics: counts.at(-1) ?? 0,
    requirements: [...requirements(extension), ...requirements(signature)],
    extensionRequirements: requirements(extension),
    ...(!isThunk
      ? {}
      : context.kind === "Protocol"
        ? { requirement: true as const }
        : { overridable: true as const, body: symbol.slice(0, -"Tj".length) }),
  };
  if (accessor && of === "Variable")
    return accessor === "getter"
      ? {
          ...shared,
          kind: "getter",
          labels: [],
          params: [],
          consumes: [],
          result: fn,
          throws: false,
        }
      : {
          ...shared,
          kind: "setter",
          labels: [""],
          params: [fn],
          consumes: [true],
          result: VOID,
          throws: false,
        };
  if (fn.k !== "function") throw new UnsupportedType(type.kind);
  const labels =
    child(node, "LabelList")?.children.map((l) => (l.kind === "Identifier" ? l.text! : "")) ?? [];
  if (accessor === "setter") {
    // It takes ownership of its arguments (`DefaultSetterConventions`,
    // lib/SIL/IR/SILFunctionType.cpp:3447), what it assigns before the others.
    return {
      ...shared,
      kind: "function",
      assigns: true,
      labels: ["", ...(labels.length > 0 ? labels : fn.params.map(() => ""))],
      params: [fn.result, ...fn.params],
      consumes: [
        true,
        ...parametersFromTree(type).map((p, i) => takesOwnership(p) ?? !isLent(fn.params[i]!)),
      ],
      result: VOID,
      throws: false,
    };
  }
  return {
    ...shared,
    kind: "function",
    labels: labels.length > 0 ? labels : fn.params.map(() => ""),
    params: fn.params,
    consumes: parametersFromTree(type).map(
      (p, i) => takesOwnership(p) ?? (isInit && !isLent(fn.params[i]!)),
    ),
    result: fn.result,
    throws: fn.throws === true,
    ...(fn.thrown ? { thrown: fn.thrown } : {}),
    ...(fn.async ? { async: true as const } : {}),
  };
}

/** What tells functions of one type and name apart, but for the module that
 *  declares each. */
function likeness(fn: FunctionSymbol): string {
  const requirements = fn.requirements.map((r) => {
    const to = r.k === "conforms" ? r.protocol : r.k === "layout" ? "class" : typeKey(r.to);
    return `${typeKey(r.type)} ${r.k} ${to}`;
  });
  return [
    fn.kind,
    fn.isStatic,
    fn.async ?? false,
    fn.requirement ?? false,
    fn.overridable ?? false,
    fn.labels
      .map((l) => `${l}:`)
      .join(""),
    fn.params
      .map((p) => typeKey(p))
      .join(),
    typeKey(fn.result),
    requirements.join(),
  ].join(" ");
}

/** The property or subscript a symbol is about, if it is a getter or says which type the
 *  `some P` of one is. */
function propertyOf(
  tree: TreeNode,
): { readonly of: "getter" | "descriptor"; readonly property: string } | null {
  let node = tree.children[0]!;
  const of = node.kind === "OpaqueTypeDescriptor" ? "descriptor" : "getter";
  if (of === "descriptor") node = node.children[0]!.children[0]!;
  const isStatic = node.kind === "Static";
  if (isStatic) node = node.children[0]!;
  if (of === "getter") {
    if (node.kind !== "Getter") return null;
    node = node.children[0]!;
  }
  return node.kind === "Variable" || node.kind === "Subscript"
    ? { of, property: JSON.stringify([isStatic, node]) }
    : null;
}

export class SymbolCatalog {
  private readonly bySymbol = new Map<string, FunctionSymbol>();
  private readonly byName = new Map<string, FunctionSymbol[]>();
  private readonly all: ReadonlySet<string>;
  readonly skipped: CatalogSkip[] = [];

  constructor(symbols: readonly string[]) {
    this.all = new Set(symbols);
    const trees = demangleTrees(symbols);
    const properties = trees.map(propertyOf);
    const descriptors = new Map(
      properties.flatMap((p, i) => (p?.of === "descriptor" ? [[p.property, symbols[i]!]] : [])),
    );
    symbols.forEach((symbol, i) => {
      try {
        const described = functionFromTree(symbol, trees[i]!);
        if (described === null) return;
        const descriptor = properties[i] && descriptors.get(properties[i].property);
        const fn =
          descriptor === undefined || descriptor === null
            ? described
            : { ...described, descriptor };
        this.bySymbol.set(symbol, fn);
        const key = `${fn.context}.${fn.name}`;
        const same = this.byName.get(key);
        if (same) same.push(fn);
        else this.byName.set(key, [fn]);
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
        this.skipped.push({ name: symbol, reason: e.message });
      }
    });
  }

  /** The function with this symbol, if a library exports it. */
  get(symbol: string): FunctionSymbol | undefined {
    return this.bySymbol.get(symbol);
  }

  /** Whether a library exports this symbol, of whatever kind. */
  has(symbol: string): boolean {
    return this.all.has(symbol);
  }

  /** Every exported function of a type, or of a module, with a name. */
  named(context: string, name: string): readonly FunctionSymbol[] {
    return this.byName.get(`${context}.${name}`) ?? [];
  }

  /** The exported functions that are what `fn` is, declared in one of `modules`.
   *  A type can go by another module's name in one place and not in another. */
  like(fn: FunctionSymbol, modules: readonly string[]): readonly FunctionSymbol[] {
    const wanted = likeness(fn);
    return (
      this.named(fn.context, fn.name)
        .filter((f) => modules.includes(f.module) && likeness(f) === wanted)
    );
  }
}
