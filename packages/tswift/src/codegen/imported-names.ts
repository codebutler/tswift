/**
 * What Swift calls the types it imports from C and Objective-C.
 *
 * An interface names an imported type the Swift way (`CoreGraphics.CGPath`,
 * `Foundation.TimeInterval`) and a symbol by its C declaration
 * (`__C.CGPathRef`, `Swift.Double`). The importer decides the one from the
 * other, with API notes and attributes no header scan sees in full, so the
 * compiler is asked: `swift-symbolgraph-extract` prints every declaration of a
 * module as Swift sees it, with its Clang identifier (USR).
 *
 * It also says two things of Swift's own declarations that the compiler's tree
 * (`compiler-tree.ts`) leaves out: which protocols a property's `some P` is of,
 * and which associated types `any P<A, B>` gives, in order.
 *
 * A module takes the compiler several seconds, so what is learned is kept in
 * `generated/_imported/`, for one SDK and compiler.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { developerTool } from "./developer-tools";
import { moduleSearch } from "./compiler-tree";
import { getActiveSDKPath, ownLibraries } from "./sdk";

const CACHE = join(import.meta.dir, "../../generated/_imported");
const TARGET = "arm64-apple-macos27.0";
/** Compiler processes at once; each uses a core and up to a gigabyte. */
const AT_ONCE = 3;

/** `foreign` is a Core Foundation class. */
export type ImportedKind = "class" | "foreign" | "struct" | "enum" | "protocol";

export interface Imported {
  readonly kind: ImportedKind;
  readonly name: string;
  readonly raw?: ImportedRaw;
}

/** What a C enum or option set holds: a Swift integer type. */
export interface ImportedRaw {
  readonly type: string;
  readonly options?: true;
}

/** By name inside the module: `CGPath`, `NSNotification.Name`. */
export type ImportedModule = Readonly<Record<string, Imported>>;

interface Fragment {
  readonly kind: string;
  readonly spelling: string;
  readonly preciseIdentifier?: string;
}

interface GraphSymbol {
  readonly kind: { readonly identifier: string };
  readonly identifier: { readonly precise: string };
  readonly pathComponents: readonly string[];
  readonly declarationFragments?: readonly Fragment[];
  /** Of a function or a subscript. */
  readonly functionSignature?: { readonly returns?: readonly Fragment[] };
}

interface GraphRelationship {
  readonly kind: string;
  readonly source: string;
  readonly target: string;
}

interface Graph {
  readonly symbols: readonly GraphSymbol[];
  readonly relationships: readonly GraphRelationship[];
}

const INTEGERS = new Set(
  ["Int", "UInt"].flatMap((n) => ["", "8", "16", "32", "64"].map((bits) => `Swift.${n}${bits}`)),
);

/** The C name in a Clang USR: of a tag, a typedef or an Objective-C type. */
function clangName(usr: string): string | null {
  return /^c:(?:@(?:T|S|SA|E|EA)@|objc\((?:cs|pl)\))([A-Za-z_]\w*)$/.exec(usr)?.[1] ?? null;
}

function importedKind(symbol: GraphSymbol): ImportedKind | null {
  switch (symbol.kind.identifier) {
    case "swift.class":
      return symbol.identifier.precise.startsWith("c:objc") ? "class" : "foreign";
    case "swift.struct":
      return "struct";
    case "swift.enum":
      return "enum";
    case "swift.protocol":
      return "protocol";
    default:
      return null;
  }
}

/** Every imported type a module's symbol graph declares. */
export function importedTypes(
  symbols: readonly GraphSymbol[],
  demangle: (mangled: readonly string[]) => readonly string[],
  relationships: readonly GraphRelationship[] = [],
): ImportedModule {
  const optionSets = new Set(
    relationships.flatMap((r) =>
      r.kind === "conformsTo" && r.target === "s:s9OptionSetP" ? [r.source] : [],
    ),
  );
  // A type made from its raw value: `init(rawValue: UInt)`.
  const raws = new Map(
    symbols.flatMap((s): [string, string][] => {
      if (s.pathComponents.at(-1) !== "init(rawValue:)") return [];
      const usr = s.declarationFragments?.find(
        (f) => f.kind === "typeIdentifier",
      )?.preciseIdentifier;
      return usr?.startsWith("s:")
        ? [
            [
              s.pathComponents
                .slice(0, -1)
                .join("."),
              `$s${usr.slice(2)}`,
            ],
          ]
        : [];
    }),
  );
  const rawNames = new Map(
    [...new Set(raws.values())].map((usr, i, all) => [usr, demangle(all)[i]!]),
  );
  const out: Record<string, Imported> = {};
  for (const s of symbols) {
    const name = clangName(s.identifier.precise);
    if (name === null) continue;
    const path = s.pathComponents.join(".");
    const kind = importedKind(s);
    if (kind === null) continue;
    const type = rawNames.get(raws.get(path) ?? "");
    const raw =
      type !== undefined && INTEGERS.has(type)
        ? { type, ...(optionSets.has(s.identifier.precise) ? { options: true as const } : {}) }
        : null;
    out[path] = { kind, name: `__C.${name}`, ...(raw ? { raw } : {}) };
  }
  return out;
}

/** The protocols after `some` in the type of each property and subscript, all
 *  by USR. */
export function opaqueValues(symbols: readonly GraphSymbol[]): Record<string, string[]> {
  return Object.fromEntries(
    symbols.flatMap((s): [string, string[]][] => {
      const kind = s.kind.identifier;
      const fragments =
        kind.endsWith("property") || kind === "swift.var"
          ? (s.declarationFragments ?? [])
          : kind.endsWith("subscript")
            ? (s.functionSignature?.returns ?? [])
            : [];
      const protocols: string[] = [];
      let at = fragments.findIndex((f) => f.kind === "keyword" && f.spelling === "some");
      if (at < 0) return [];
      for (at++; at < fragments.length; at++) {
        const { kind, spelling, preciseIdentifier } = fragments[at]!;
        if (preciseIdentifier !== undefined) protocols.push(preciseIdentifier);
        else if (kind === "text" && protocols.length > 0 && spelling.trim() !== "&") break;
      }
      return [[s.identifier.precise, protocols]];
    }),
  );
}

/** The associated types that each `protocol P<A, B>` names, by the protocol's USR. */
export function primaryAssociatedTypes(symbols: readonly GraphSymbol[]): Record<string, string[]> {
  return Object.fromEntries(
    symbols.flatMap((s): [string, string[]][] => {
      if (s.kind.identifier !== "swift.protocol") return [];
      const fragments = s.declarationFragments ?? [];
      const name = fragments.findIndex((f) => f.kind === "identifier");
      // Anything else after the name starts what the protocol inherits.
      if (fragments[name + 1]?.spelling.trim() !== "<") return [];
      const end = fragments.findIndex(
        (f, i) => i > name + 1 && f.kind === "text" && f.spelling.trim() !== ",",
      );
      return [
        [
          s.identifier.precise,
          fragments
            .slice(name + 2, end < 0 ? undefined : end)
            .filter((f) => f.kind !== "text")
            .map((f) => f.spelling),
        ],
      ];
    }),
  );
}

function demangleTypes(mangled: readonly string[]): string[] {
  if (mangled.length === 0) return [];
  const run = spawnSync(developerTool("swift-demangle"), ["-compact"], {
    input: mangled.join("\n"),
    encoding: "utf8",
  });
  if (run.status !== 0)
    throw new Error(`swift-demangle failed: ${run.stderr || run.error?.message}`);
  return (
    run.stdout
      .trimEnd()
      .split("\n")
  );
}

/** What is kept of a module. */
interface Extracted {
  readonly types: ImportedModule;
  readonly some: Readonly<Record<string, readonly string[]>>;
  readonly primary: Readonly<Record<string, readonly string[]>>;
}

async function extract(module: string): Promise<Extracted> {
  const dir = mkdtempSync(join(tmpdir(), "symbol-graph-"));
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        developerTool("swift-symbolgraph-extract"),
        [
          "-module-name",
          module,
          "-target",
          TARGET,
          "-sdk",
          getActiveSDKPath(),
          ...moduleSearch(),
          "-output-dir",
          dir,
          // A public name that starts with `_` counts as `internal` here
          // (`isImplicitlyPrivate`, lib/SymbolGraphGen/SymbolGraph.cpp:743).
          "-minimum-access-level",
          "internal",
          "-skip-synthesized-members",
        ],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      let text = "";
      child.stderr.on("data", (d: Buffer) => {
        text += d.toString();
      });
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`cannot read module ${module}: ${text.trim().slice(-600)}`)),
      );
    });
    const read = (file: string): Graph =>
      JSON.parse(readFileSync(join(dir, file), "utf8")) as Graph;
    const files = readdirSync(dir);
    const own = `${module}.symbols.json`;
    // A module that only extends others' types gets a file for each of those.
    const { symbols, relationships } = files.includes(own)
      ? read(own)
      : { symbols: [], relationships: [] };
    return {
      types: importedTypes(symbols, demangleTypes, relationships),
      some: Object.assign(
        {},
        opaqueValues(symbols),
        ...files
          .filter((f) => f !== own)
          .map((f) => opaqueValues(read(f).symbols)),
      ) as Record<string, string[]>,
      primary: primaryAssociatedTypes(symbols),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Changes when what is kept does. */
const FORMAT = 7;

/** The SDK and compiler an answer holds for. */
function edition(): string {
  const settings = JSON.parse(
    readFileSync(join(getActiveSDKPath(), "SDKSettings.json"), "utf8"),
  ) as { Version: string };
  const run = spawnSync(developerTool("swiftc"), ["--version"], { encoding: "utf8" });
  if (run.status !== 0)
    throw new Error(`swiftc --version failed: ${run.stderr || run.error?.message}`);
  return `${settings.Version} ${run.stdout.split("\n")[0]} ${FORMAT}`;
}

/** The imported types of several modules, and their `some P` properties and subscripts, from the cache where it is current. */
export async function loadImportedModules(modules: Iterable<string>): Promise<ImportedNames> {
  const key = edition();
  const found = new Map<string, Extracted>();
  const pending: string[] = [];
  for (const module of new Set(modules)) {
    const file = join(CACHE, `${module}.json`);
    // Another build of a library that is not Apple's can have the same edition.
    const kept =
      !ownLibraries.has(module) && existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")) as Extracted & { edition: string })
        : null;
    if (kept?.edition === key) found.set(module, kept);
    else pending.push(module);
  }
  mkdirSync(CACHE, { recursive: true });
  const worker = async (): Promise<void> => {
    for (let module = pending.shift(); module !== undefined; module = pending.shift()) {
      const made = await extract(module);
      if (!ownLibraries.has(module))
        writeFileSync(join(CACHE, `${module}.json`), JSON.stringify({ edition: key, ...made }));
      found.set(module, made);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  const all = [...found.values()];
  return new ImportedNames(
    new Map([...found].map(([m, { types }]) => [m, types])),
    new Map(all.flatMap(({ some }) => Object.entries(some))),
    new Map(all.flatMap(({ primary }) => Object.entries(primary))),
  );
}

export class ImportedNames {
  private readonly kinds = new Map<string, ImportedKind>();
  private readonly raws = new Map<string, ImportedRaw>();

  /** Of everything but protocols: `NSObject` is a class and a protocol too. */
  private readonly swiftNames = new Map<string, string>();
  private readonly protocolNames = new Map<string, string>();

  constructor(
    modules: ReadonlyMap<string, ImportedModule>,
    private readonly opaque: ReadonlyMap<string, readonly string[]> = new Map(),
    private readonly primaries: ReadonlyMap<string, readonly string[]> = new Map(),
  ) {
    for (const [module, types] of modules) {
      for (const [path, type] of Object.entries(types)) {
        const isProtocol = type.kind === "protocol";
        (isProtocol ? this.protocolNames : this.swiftNames).set(type.name, `${module}.${path}`);
        if (!isProtocol || !this.kinds.has(type.name)) this.kinds.set(type.name, type.kind);
        if (type.raw) this.raws.set(type.name, type.raw);
      }
    }
  }

  /** The protocols, by USR, of the property or subscript with this USR, declared `some P`. */
  some(usr: string): readonly string[] | undefined {
    return this.opaque.get(usr);
  }

  /** The associated types that `any P<A, B>` gives, `P` being the protocol with this USR. */
  primary(usr: string): readonly string[] | undefined {
    return this.primaries.get(usr);
  }

  /** `Foundation.URLSession` for `__C.NSURLSession`. */
  swiftName(name: string, isProtocol = false): string | undefined {
    return (isProtocol ? this.protocolNames : this.swiftNames).get(name);
  }

  /** What an imported type is, by the name symbols use. */
  kind(name: string): ImportedKind | undefined {
    return this.kinds.get(name);
  }

  /** What a C enum or option set holds, by the same name. */
  raw(name: string): ImportedRaw | undefined {
    return this.raws.get(name);
  }
}
