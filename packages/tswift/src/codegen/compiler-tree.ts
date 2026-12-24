/**
 * A module's interface as the compiler reads it.
 *
 * `swift-frontend -dump-ast` prints every declaration type-checked: its symbol
 * (a USR, `s:` where a symbol has `$s`), its types as symbols write them, its
 * minimal generic signature, its availability, and only the arms of `#if` that
 * are taken. Nothing here, and nothing that uses this, reads Swift.
 *
 * The format belongs to the compiler and changes with it. What is used of it is
 * below; `tests/codegen/compiler-tree.test.ts` says what it has to be.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { developerTool } from "./developer-tools";
import { getActiveSDKPath, ownLibraries } from "./sdk";
import type { GenericName } from "./swift-source";

/** Bytes into the interface. `end` is where the last token STARTS. */
export interface NodeRange {
  readonly start: number;
  readonly end: number;
}

export interface NameNode {
  readonly base_name: {
    readonly name?: string;
    readonly special?: "init" | "subscript" | "deinit";
  };
  /** A label for each argument, "" for none. */
  readonly args?: readonly string[];
}

export interface RequirementNode {
  readonly kind: "conforms_to" | "same_type" | "subclass_of" | "has_layout" | "same_shape";
  readonly first_type: string;
  readonly second_type?: string;
  /** A USR. */
  readonly protocol?: string;
  readonly layout?: string;
}

export interface SignatureNode {
  readonly generic_params?: readonly string[];
  readonly generic_reqs?: readonly RequirementNode[];
}

export interface AttributeNode {
  /** `available_attr`, `frozen_attr`, `custom_attr`… */
  readonly _kind: string;
  readonly range?: NodeRange;
  /** Of `available_attr`. */
  readonly domain?: string;
  readonly introduced?: string;
  readonly deprecated?: string | true;
  readonly obsoleted?: string;
  readonly unavailable?: true;
  /** Of `custom_attr`: a result builder, a property wrapper or an actor. */
  readonly type?: string;
  /** Of `nonisolated_attr`. */
  readonly nonsending?: true;
  readonly unsafe?: true;
  /** Of one the compiler added. */
  readonly implicit?: true;
  /** Of `originally_defined_in_attr`. */
  readonly mangling_module?: string;
  readonly platform?: string;
  /** Of `reference_ownership_attr`. */
  readonly weak?: true;
  readonly unowned?: true;
  /** Of `export_attr`: `implementation`, or `interface`. */
  readonly kind?: string;
}

/** An expression, of which there are many kinds. */
export interface ExprNode {
  readonly _kind: string;
  readonly type?: string;
  readonly range?: NodeRange;
  readonly value?: string | boolean;
  readonly negative?: true;
  readonly implicit?: true;
  readonly [field: string]: unknown;
}

export interface ParameterNode {
  readonly name?: NameNode;
  readonly apiName?: string;
  readonly interface_type?: string;
  readonly inout?: true;
  readonly variadic?: true;
  readonly autoclosure?: true;
  readonly __owned?: true;
  readonly __shared?: true;
  readonly consuming?: true;
  readonly borrowing?: true;
  readonly implicitly_copyable_consuming?: true;
  readonly default_arg?: string;
  readonly expression?: ExprNode;
  readonly attrs?: readonly AttributeNode[];
}

export interface ConformanceNode {
  readonly _kind: string;
  /** A USR. */
  readonly protocol: string;
  readonly source_kind?: "explicit" | "implied" | "synthesized" | "inherited";
}

export interface DeclNode {
  /** `func_decl`, `struct_decl`, `extension_decl`… */
  readonly _kind: string;
  readonly usr?: string;
  readonly range?: NodeRange;
  readonly name?: NameNode;
  readonly interface_type?: string;
  readonly generic_signature?: SignatureNode;
  readonly access?: "public" | "open" | "package" | "internal" | "private" | "fileprivate";
  readonly implicit?: true;
  readonly static?: true;
  readonly attrs?: readonly AttributeNode[];
  readonly members?: readonly DeclNode[];
  /** Of a type: whether its layout may change. */
  readonly resilient?: true;
  readonly non_resilient?: true;
  readonly inherits?: {
    readonly conformances?: readonly ConformanceNode[];
    /** What a protocol refines, or a protocol's own `where` says: USRs. */
    readonly protocols?: readonly string[];
    readonly superclass_type?: string;
    readonly raw_type?: string;
  };
  /** Of a protocol. */
  readonly requirement_signature?: { readonly requirements?: readonly RequirementNode[] };
  readonly where_requirements?: readonly unknown[];
  /** Of an extension. */
  readonly extended_type?: string;
  /** Of a function or an accessor. */
  readonly params?: { readonly range?: NodeRange; readonly params?: readonly ParameterNode[] };
  readonly result?: string;
  readonly thrown_type?: string;
  readonly failable?: string;
  readonly implicit_self_decl?: ParameterNode;
  readonly body?: ExprNode;
  readonly opaque_result_decl?: {
    readonly generic_params?: readonly string[];
    readonly reqs?: readonly RequirementNode[];
  };
  /** The USRs of what it overrides. Those of C and Objective-C begin with `c:`. */
  readonly override?: readonly string[];
  /** Of an accessor: which one it is. */
  readonly get?: true;
  readonly set?: true;
  /** One that lends the value, to read or to change where it is. */
  readonly _read?: true;
  readonly _modify?: true;
  readonly init?: true;
  /** Of a subscript: what it gives. */
  readonly element?: string;
  /** Of a property or subscript. The parameters of a subscript are here. */
  readonly accessors?: readonly DeclNode[];
  readonly readImpl?: string;
  readonly writeImpl?: string;
  readonly immutable?: true;
  readonly let?: true;
  /** Of an alias: what it stands for. */
  readonly type?: string;
  /** Of one that is only read: its generic parameters. */
  readonly generic_params?: readonly DeclNode[];
  /** Of a generic parameter. */
  readonly param_kind?: "type" | "pack" | "value";
  /** Of an import. */
  readonly module_path?: readonly string[];
}

export interface SourceTree {
  readonly items: readonly DeclNode[];
  /** The interface, which ranges are of. */
  readonly source: Buffer;
}

const FLAGS = "// swift-module-flags: ";
/** The flags the compiler writes in an interface (`ModuleInterfaceOption` in
 *  include/swift/Option/Options.td and FrontendOptions.td), and whether one has
 *  a value. An interface is somebody else's file: with any flag allowed it
 *  could have the compiler load a plugin or write to a path of its choosing.
 *  What the compiler does with the interfaces it finds for an `import` is its
 *  own affair, as for anything in Swift that uses the library. */
const FLAG_VALUES: Readonly<Record<string, boolean>> = {
  "-allowable-client": true,
  "-assert-config": true,
  "-autolink-force-load": false,
  "-disable-experimental-feature": true,
  "-disable-force-load-symbols": false,
  "-disable-objc-attr-requires-foundation-module": false,
  "-disable-objc-interop": false,
  "-disable-upcoming-feature": true,
  "-enable-bare-slash-regex": false,
  "-enable-builtin-module": false,
  "-disable-experimental-clang-importer-diagnostics": false,
  "-enable-experimental-async-top-level": false,
  "-enable-experimental-distributed": false,
  "-enable-experimental-eager-clang-module-diagnostics": false,
  "-enable-experimental-flow-sensitive-concurrent-captures": false,
  "-enable-experimental-move-only": false,
  "-enable-experimental-opaque-type-erasure": false,
  "-enable-experimental-pairwise-build-block": false,
  "-enable-objc-attr-requires-foundation-module": false,
  "-enable-resilience": false,
  "-public-autolink-library": true,
  "-enable-experimental-concise-pound-file": false,
  "-enable-experimental-concurrency": false,
  "-enable-experimental-feature": true,
  "-enable-library-evolution": false,
  "-enable-objc-interop": false,
  "-enable-upcoming-feature": true,
  "-enforce-exclusivity=checked": false,
  "-enforce-exclusivity=unchecked": false,
  "-experimental-c-foreign-reference-types": false,
  "-export-as": true,
  "-language-mode": true,
  "-library-level": true,
  "-module-abi-name": true,
  "-module-alias": true,
  "-module-link-name": true,
  "-module-name": true,
  "-package-description-version": true,
  "-package-name": true,
  "-parse-stdlib": false,
  "-static": false,
  "-swift-version": true,
  "-target-min-inlining-version": true,
  "-user-module-version": true,
};
/** Of a target there is only this SDK's, and nothing here is optimized. */
const NOT_PASSED: Readonly<Record<string, boolean>> = {
  "-O": false,
  "-Onone": false,
  "-Oplayground": false,
  "-Osize": false,
  "-Ounchecked": false,
  "-target": true,
  "-target-arch-variant": true,
  "-target-cpu": true,
  "-target-variant": true,
};

/** Every flag in an interface, and its value where it has one. */
function flagsIn(source: string): string[] {
  const lines = source
    .split("\n")
    .filter((l) => l.startsWith(FLAGS));
  if (lines.length !== 1)
    throw new Error(`an interface with ${lines.length} lines of swift-module-flags`);
  const line = lines[0]!.slice(FLAGS.length);
  const words: string[] = [""];
  let quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    else if (c === " " && !quoted) words.push("");
    else words[words.length - 1] += c;
  }
  return words;
}

/** The value of one of an interface's flags. */
export function interfaceFlag(source: string, flag: string): string | undefined {
  const words = flagsIn(source);
  const at = words.indexOf(flag);
  return at < 0 ? undefined : words[at + 1];
}

/** The compiler flags an interface asks for. */
export function interfaceFlags(source: string): string[] {
  const words = flagsIn(source).filter((w) => w !== "");
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const flag = words[i]!;
    const left = Object.hasOwn(NOT_PASSED, flag);
    if (!left && !Object.hasOwn(FLAG_VALUES, flag))
      throw new Error(
        `an interface with the flag ${flag}, which the compiler does not write in one`,
      );
    const own = [flag, ...((left ? NOT_PASSED : FLAG_VALUES)[flag] ? [words[++i] ?? ""] : [])];
    // The compiler reads more arguments from a file named by an `@`.
    if (own.some((word) => word === "" || word.startsWith("@")))
      throw new Error(`an interface with ${flag} ${own[1]}, which is no value for it`);
    if (!left) out.push(...own);
  }
  return out;
}

const FEATURE = "-enable-experimental-feature";

/** `source` with the language features that another interface asks for too.
 *  What uses one is in an `#if`, and gone without it. */
export function withFeaturesOf(source: string, other: string): string {
  const flags = interfaceFlags(other);
  const features = flags.flatMap((f, i) => (flags[i - 1] === FEATURE ? [`${FEATURE} ${f} `] : []));
  return source.replace(FLAGS, () => `${FLAGS}${features.join("")}`);
}

const SPECIALIZE = /"_kind":"specialize_attr","range":\{"start":(\d+),"end":(\d+)\}/g;

/** `source` with its `@_specialize` attributes made spaces, going by where
 *  `printed`, the compiler's tree of it, says they are.
 *
 *  A type with an attribute in one breaks the rest of the tree: it is never
 *  closed (`visitAttributedTypeRepr` has no `printFoot`,
 *  lib/AST/ASTDumper.cpp:4733). They say how Apple compiled a function, and
 *  nothing about calling it. */
export function withoutSpecializations(source: Buffer, printed: string): Buffer {
  const out = Buffer.from(source);
  // The range starts after the `@`.
  for (const [, start, end] of printed.matchAll(SPECIALIZE))
    out.fill(" ", Number(start) - 1, Number(end) + 1);
  return out;
}

function parse(printed: string): readonly DeclNode[] | null {
  try {
    return (JSON.parse(printed) as { items: DeclNode[] }).items;
  } catch {
    return null;
  }
}

/** What SDK's version a target names. */
function sdkVersion(sdk: string): string {
  return (JSON.parse(readFileSync(join(sdk, "SDKSettings.json"), "utf8")) as { Version: string })
    .Version;
}

/** `ast` is the tree with everything resolved, `parse` what was only read. */
type Stage = "ast" | "parse";

/** Where the compiler finds the modules that are not Apple's. */
export function moduleSearch(): string[] {
  return [...ownLibraries.values()].flatMap((l) => ["-I", moduleDirectory(l.interface)]);
}

/** A module is `<Module>.swiftinterface`, or a folder `<Module>.swiftmodule`
 *  with one for each architecture. */
function moduleDirectory(path: string): string {
  const directory = dirname(path);
  return extname(directory) === ".swiftmodule" ? dirname(directory) : directory;
}

/** The arguments that make the compiler do something with an interface. */
function compilerArguments(action: readonly string[], path: string, source: Buffer): string[] {
  const sdk = getActiveSDKPath();
  return [
    ...action,
    path,
    ...interfaceFlags(source.toString("utf8")),
    "-target",
    `arm64e-apple-macos${sdkVersion(sdk)}`,
    "-sdk",
    sdk,
    "-module-cache-path",
    join(tmpdir(), "tswift-modules"),
    ...moduleSearch(),
    "-disable-availability-checking",
    "-suppress-warnings",
    "-disable-objc-attr-requires-foundation-module",
    "-parse-as-library",
    // After what the interface asks for.
    "-Onone",
  ];
}

async function print(action: readonly string[], path: string, source: Buffer): Promise<string> {
  const run = Bun.spawn(
    [developerTool("swift-frontend"), ...compilerArguments(action, path, source)],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [printed, said, status] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  if (status !== 0) throw new Error(`the compiler cannot read ${path}:\n${said.slice(0, 4000)}`);
  return printed;
}

/** Do something with a file that has the name of the interface at `path`. */
async function withCopy<T>(path: string, use: (copy: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "interface-"));
  try {
    return await use(join(dir, basename(path)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The LLVM code of `source`, a copy of the interface at `path` whose
 *  functions have bodies. Values have the names IRGen gives them. */
export function compileInterface(path: string, source: Buffer): Promise<string> {
  return withCopy(path, (copy) => {
    writeFileSync(copy, source);
    return print(
      [
        "-emit-irgen",
        "-unavailable-decl-optimization=complete",
        "-disable-llvm-verify",
        "-enable-experimental-feature",
        "Lifetimes",
      ],
      copy,
      source,
    );
  });
}

/** The tree of `source`, the interface at `path` or a changed copy of it. */
function treeOf(stage: Stage, path: string, source: Buffer): Promise<readonly DeclNode[]> {
  // The parser's tree has the type of a `let` parameter looked up, and whether
  // what is found is visible is decided from the file's imports, which only the
  // typed tree resolves: it reads a list that is not there
  // (`hasTestableOrPrivateImport`, lib/AST/Module.cpp:2906) and sometimes
  // crashes. Without access control nothing asks (lib/AST/Decl.cpp:5316).
  const action = [
    `-dump-${stage}`,
    "-dump-ast-format",
    "json",
    ...(stage === "parse" ? ["-disable-access-control"] : []),
  ];
  return withCopy(path, async (copy) => {
    writeFileSync(copy, source);
    const printed = await print(action, copy, source);
    const items = parse(printed);
    if (items) return items;
    const plain = withoutSpecializations(source, printed);
    writeFileSync(copy, plain);
    const again = parse(await print(action, copy, plain));
    if (!again) throw new Error(`the compiler's tree of ${path} is not JSON`);
    return again;
  });
}

async function readTree(path: string): Promise<SourceTree> {
  const source = readFileSync(path);
  return { items: await treeOf("ast", path, source), source };
}

/**
 * An interface for the parser alone, which prints the names of generic
 * parameters, as the typed tree does not. Everything stays where it was, since
 * where a declaration starts is what the two trees are joined by.
 *
 * - Only the compiler's flags and the lines of declarations the typed tree has
 *   are left. The parser does
 *   not decide a `#if` when it prints its tree, and leaves out what is in one
 *   (`DisablePoundIfEvaluation`, lib/Frontend/Frontend.cpp:1777).
 * - Bodies are emptied and a typealias is one of `A`: their types are printed
 *   with attributes, which breaks the JSON.
 * - An extension is made one of a type there is not. The compiler looks for the
 *   type, and then leaves out the parameters that names.
 */
function unresolved({ items, source }: SourceTree): Buffer {
  const newline = 10;
  const space = 32;
  const out = Buffer.alloc(source.length, space);
  for (let at = source.indexOf(newline); at !== -1; at = source.indexOf(newline, at + 1))
    out[at] = newline;
  const lineStart = (at: number): number => source.lastIndexOf(newline, at) + 1;
  const lineEnd = (at: number): number => {
    const end = source.indexOf(newline, at);
    return end === -1 ? source.length : end;
  };
  const keep = (from: number, to: number): void => {
    source.copy(out, from, from, to);
  };
  const blank = (from: number, to: number): void => {
    for (let i = from; i < to; i++) if (out[i] !== newline) out[i] = space;
  };
  const visit = (node: DeclNode): void => {
    if (!node.range || node.implicit) return;
    const { start, end } = node.range;
    if (node.members) {
      keep(lineStart(start), lineEnd(start));
      keep(lineStart(end), lineEnd(end));
      if (node._kind === "extension_decl") out.write("X", start + "extension ".length);
    } else keep(lineStart(start), lineEnd(end));
    if (node._kind === "typealias") {
      blank(start, lineEnd(end));
      out.write(`typealias ${node.name!.base_name.name!}=A`, start);
    }
    node.members?.forEach(visit);
    for (const { body } of [node, ...(node.accessors ?? [])])
      if (body?.range) blank(body.range.start + 1, body.range.end);
  };
  keep(0, lineEnd(source.indexOf(FLAGS)));
  items.forEach(visit);
  return out;
}

/** The generic parameters each declaration names, by where it starts. The
 *  resolved tree has only their positions. */
export async function genericNames(
  path: string,
  tree: SourceTree,
): Promise<ReadonlyMap<number, readonly GenericName[]>> {
  const out = new Map<number, readonly GenericName[]>();
  const visit = (node: DeclNode): void => {
    if (node.range && node.generic_params) {
      out.set(
        node.range.start,
        node.generic_params.map((g) => ({
          name: g.name!.base_name.name!,
          ...(g.param_kind === "pack" ? { isPack: true as const } : {}),
        })),
      );
    }
    node.members?.forEach(visit);
  };
  (await treeOf("parse", path, unresolved(tree))).forEach(visit);
  return out;
}

const read = new Map<string, Promise<SourceTree>>();

/** The tree of the interface at `path`. */
export function interfaceTree(path: string): Promise<SourceTree> {
  const known = read.get(path);
  if (known) return known;
  const made = readTree(path);
  read.set(path, made);
  return made;
}
