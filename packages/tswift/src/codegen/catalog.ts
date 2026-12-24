/**
 * The function catalog of a set of modules, and its TypeScript declarations:
 * every public function of their types that can be called on macOS, with its
 * symbol, types and default arguments, and a reason for each one that cannot.
 */
import {
  BRIDGED_TYPES,
  exportedDescriptors,
  FunctionCatalogBuilder,
  namesIn,
  type Block,
  type CatalogFunction,
  type CatalogParam,
  type DescriptorEntry,
  type EmittedType,
  type FunctionCatalog,
} from "./function-catalog";
import { ClientFunctions } from "./client-functions";
import { interfaceOf, swiftUIOverlay } from "./api-frameworks";
import { isPublic } from "./declarations";
import { readDeclarations } from "./read-declarations";
import { GenericNames } from "./generic-names";
import { compiledFunctions } from "./interface-bodies";
import { loadImportedModules, type ImportedKind, type ImportedRaw } from "./imported-names";
import { Passing } from "./passing";
import { librariesOf, SymbolCatalog, type CatalogSkip } from "./symbol-catalog";
import { SwiftDeclarations, type EnumCase } from "./swift-declarations";
import {
  keptParameters,
  type Conformances,
  type GenericType,
  type KeptTypes,
} from "./type-parameters";
import { mergeCatalogs } from "../runtime/catalogs";
import { FunctionLibrary } from "../runtime/function-call";
import { SwiftRuntime } from "../runtime";
import { clientLibrary } from "../native-library";

export interface Emitted {
  readonly catalog: FunctionCatalog;
  readonly conformances: ReadonlyMap<string, ReadonlySet<string>>;
  readonly cases: ReadonlyMap<string, readonly EnumCase[]>;
  readonly types: ReadonlyMap<string, GenericType>;
  readonly skipped: readonly CatalogSkip[];
}

/** Takes the overrides that something callable leads to out of what is skipped.
 *  `others` are the catalogs of the modules a class can inherit from. */
export function withoutInherited(
  emitted: Emitted,
  others: readonly FunctionCatalog[] = [],
): Emitted {
  const callable = new Set(
    [emitted.catalog, ...others].flatMap((c) =>
      Object.values(c.functions)
        .flatMap((byName) =>
          Object.values(byName)
            .flat()
            .map((f) => (f.symbol.endsWith("Tj") ? f.symbol.slice(0, -"Tj".length) : f.symbol)),
        ),
    ),
  );
  const overrides = new Map(
    emitted.skipped.flatMap((s) => (s.override ? [[s.override.symbol, s.override.of]] : [])),
  );
  const leads = (symbol: string): boolean =>
    callable.has(symbol) ||
    (overrides
      .get(symbol)
      ?.some(leads) ??
      false);
  return { ...emitted, skipped: emitted.skipped.filter((s) => !s.override?.of.some(leads)) };
}

/** `base` is the catalog this one is added to, and `clientIndex` where the index
 *  of a module's client library is. */
export async function buildCatalog(
  frameworks: readonly string[],
  base: Pick<FunctionCatalog, "blocks" | "descriptors" | "functions"> = {
    blocks: {},
    descriptors: {},
    functions: {},
  },
  clientIndex = (module: string): string => clientLibrary(module, "json"),
): Promise<Emitted> {
  const { imported, declarations } = await readDeclarations(frameworks);
  const [opaque, client, names, defined] = await Promise.all([
    loadImportedModules(declarations.withOpaqueValues()),
    ClientFunctions.shipped(frameworks, interfaceOf, clientIndex),
    GenericNames.read(declarations, imported),
    Promise.all(
      declarations
        .interfaces()
        .flatMap(([module, path, tree]) =>
          frameworks.includes(module) ? [compiledFunctions(path, tree)] : [],
        ),
    ),
  ]);
  const builder = new FunctionCatalogBuilder({
    declarations,
    some: (usr) => opaque.some(usr),
    passing: new Passing(declarations),
    client,
    names,
    defined: new Map(defined.flatMap((d) => [...d])),
    symbols: new SymbolCatalog([
      ...new Set(frameworks.flatMap((f) => librariesOf(f).flatMap((l) => l.symbols()))),
    ]),
  });

  const all: [name: string, fn: CatalogFunction][] = [];
  const conformances = new Map<string, Set<string>>();
  const cases = new Map<string, EnumCase[]>();
  for (const scope of declarations.scopes) {
    if (!frameworks.includes(scope.module)) continue;
    if (scope.nominal || scope.isExtension) {
      const known = conformances.get(scope.context) ?? new Set();
      conformances.set(scope.context, known);
      for (const name of declarations.conformances(scope.chain.at(-1)!)) known.add(name);
      const found = builder.cases(scope);
      if (found.length > 0)
        cases.set(scope.context, [...(cases.get(scope.context) ?? []), ...found]);
    }
    all.push(...builder.functions(scope));
  }

  const types = new Map<string, GenericType>();
  // A class can inherit from one of a module that is not described here.
  const elsewhere = new Map<string, string[]>();
  for (const scope of declarations.scopes) {
    if (!frameworks.includes(scope.module) && (scope.nominal || scope.isExtension))
      elsewhere.set(scope.context, [
        ...(elsewhere.get(scope.context) ?? []),
        ...declarations.conformances(scope.chain.at(-1)!),
      ]);
  }
  const conformsTo = (name: string, found = new Set<string>()): Set<string> => {
    for (const p of [
      ...(conformances.get(name) ?? []),
      ...(elsewhere.get(name) ?? []),
      ...declarations.refined(name),
    ]) {
      const kind = declarations.nominal(p)?.kind;
      if (!found.has(p) && (kind === "protocol" || kind === "class")) conformsTo(p, found.add(p));
    }
    return found;
  };
  for (const { nominal } of declarations.scopes) {
    if (!nominal || nominal.kind === "protocol" || !frameworks.includes(nominal.module)) continue;
    types.set(nominal.name, {
      depths: declarations.depths(nominal.node.generic_signature),
      associated: declarations.associatedTypes(nominal, conformsTo(nominal.name)),
    });
  }

  const known = new Map<string, DescriptorEntry>(Object.entries(base.descriptors));
  const searched = new Set<string>();
  const descriptor = (name: string): DescriptorEntry | undefined => {
    for (const module of [name.split(".")[0]!, declarations.nominal(name)?.module]) {
      if (module === undefined || searched.has(module)) continue;
      searched.add(module);
      for (const { library, symbols } of librariesOf(module)) {
        for (const [k, v] of exportedDescriptors(library, symbols()))
          if (!known.has(k)) known.set(k, v);
      }
    }
    return known.get(name);
  };
  // A framework also exports the types it nests in another module's.
  for (const framework of frameworks) descriptor(`${framework}.`);
  const skipped = [...builder.skipped];
  const descriptors: Record<string, DescriptorEntry> = {};
  const functions: Record<string, Record<string, CatalogFunction[]>> = {};
  const importedKinds: Record<string, ImportedKind> = {};
  const raws: Record<string, ImportedRaw> = {};
  const emittedTypes: Record<string, EmittedType> = {};
  const seen = new Map<string, string>();
  for (const name of BRIDGED_TYPES) {
    const found = descriptor(name);
    if (!found) throw new Error(`no library exports ${name}`);
    descriptors[name] = found;
  }
  // A type may have no function at all, as an enum with nothing but cases. An
  // extension around one has no access level.
  for (const { nominal } of declarations.scopes) {
    if (
      !nominal ||
      !frameworks.includes(nominal.module) ||
      !nominal.chain.every((n) => n._kind === "extension_decl" || isPublic(n)) ||
      declarations.availability({ context: nominal.name, chain: nominal.chain }).unavailable
    )
      continue;
    const found = descriptor(nominal.name);
    if (found) descriptors[nominal.name] = found;
  }
  /** Take on what a function's types need, or give the one no library has. */
  const needed = (fn: CatalogFunction): string | null => {
    const mentioned = [...new Set(namesIn(fn))];
    for (const n of new Set([...mentioned, fn.context])) {
      const kind = imported.kind(n);
      if (kind) importedKinds[n] = kind;
      const type = client.type(n);
      if (type) emittedTypes[n] = type;
      const raw = imported.raw(n);
      if (!raw) continue;
      raws[n] = raw;
      descriptors[raw.type] = descriptor(raw.type)!;
      if (raw.options)
        conformances.set(n, (conformances.get(n) ?? new Set()).add("Swift.OptionSet"));
    }
    const names = mentioned.filter((n) => !n.startsWith("__C.") && n !== "Swift.AnyObject");
    const missing = names.find((n) => !descriptor(n) && !declarations.isMarker(n));
    if (missing !== undefined) return missing;
    // Not every type with static members has one.
    for (const n of [...names, fn.context]) {
      const found = descriptor(n);
      if (found) descriptors[n] = found;
    }
    return null;
  };
  const blockTypes = new Set([
    ...[...builder.blocks.values()].map((b) => b.type),
    ...builder
      .empties()
      .map(([, type]) => type),
  ]);
  for (const [name, fn] of all) {
    if (fn.internal && !(name === "init" && blockTypes.has(fn.context))) continue;
    // A re-exported declaration appears once per module, the same each time.
    const written = JSON.stringify([name, fn]);
    const before = seen.get(fn.symbol);
    if (before === written) continue;
    if (before !== undefined)
      throw new Error(`two declarations claim ${fn.symbol}:\n  ${before}\n  ${written}`);
    seen.set(fn.symbol, written);
    const missing = needed(fn);
    if (missing !== null) {
      skipped.push({
        name: `${fn.context}.${name}(${fn.params.map((p) => `${p.label || "_"}:`).join("")})`,
        reason: `no library exports ${missing}`,
      });
      continue;
    }
    ((functions[fn.context] ??= {})[name] ??= []).push(fn);
  }
  for (const [symbol, fn] of builder.defaults) {
    const missing = needed(fn);
    if (missing !== null) throw new Error(`no library exports ${missing}, for ${symbol}`);
  }
  const paths: Record<string, Record<string, CatalogFunction[]>> = {};
  for (const [context, own] of builder.paths) {
    for (const [name, all] of own) {
      const found = all.filter((fn) => {
        const missing = needed(fn);
        if (missing !== null)
          skipped.push({ name: `\\${context}.${name}`, reason: `no library exports ${missing}` });
        return missing === null;
      });
      if (found.length > 0) (paths[context] ??= {})[name] = found;
    }
  }
  const selfPath = builder.selfPath();
  if (selfPath) needed(selfPath);
  const blocks: Record<string, Block> = {};
  for (const [protocol, block] of builder.blocks) {
    const type = block.k === "pack" ? descriptor(block.type) : undefined;
    if (type) descriptors[block.type] = type;
    if (type ?? functions[block.type]?.[block.k === "tuple" ? "init" : "buildBlock"])
      blocks[protocol] = block;
    else
      skipped.push({ name: `blocks of ${protocol}`, reason: `${block.type} has nothing to call` });
  }
  const refines = builder.refinements(
    Object.entries(descriptors)
      .flatMap(([name, d]) => (d.kind === "protocol" ? [name] : [])),
  );
  const givesStatics = (p: string): boolean =>
    [functions[p], base.functions[p]].some((all) =>
      Object.values(all ?? {})
        .some((fs) => fs.some((f) => f.isStatic && !f.internal)),
    );
  const conforming = Object.fromEntries(
    [...new Set([...types.keys(), ...conformances.keys()])]
      .filter(
        (n) =>
          types
            .get(n)
            ?.depths.some((d) => d > 0) ?? declarations.nominal(n)?.kind !== "protocol",
      )
      .map(
        (n) =>
          [
            n,
            [...conformsTo(n)]
              .filter(givesStatics)
              .sort(),
          ] as const,
      )
      .filter(([, all]) => all.length > 0),
  );
  const caseDefaults: Record<string, Record<string, readonly CatalogParam[]>> = {};
  const caseVersions: Record<string, Record<string, string>> = {};
  for (const [name, declared] of cases) {
    const versions = declared.flatMap((c) =>
      c.introduced === undefined ? [] : [[c.name, c.introduced]],
    );
    if (versions.length > 0) caseVersions[name] = Object.fromEntries(versions);
    const found = declared.flatMap(({ name: its, payload }) =>
      payload?.some((p) => p.default) ? [[its, payload]] : [],
    );
    if (found.length > 0) caseDefaults[name] = Object.fromEntries(found);
  }
  const empties = Object.fromEntries(
    builder
      .empties()
      .filter(
        ([protocol, type]) =>
          protocol in blocks &&
          conformances
            .get(type)
            ?.has(protocol) &&
          functions[type]?.init,
      ),
  );
  return {
    catalog: {
      frameworks,
      descriptors,
      functions,
      defaults: Object.fromEntries(builder.defaults),
      paths,
      selfPath,
      imported: importedKinds,
      raws,
      emitted: emittedTypes,
      blocks,
      builders: builder.buildersOf(new Set([...Object.keys(base.blocks), ...Object.keys(blocks)])),
      empties,
      refines,
      conforming,
      cases: caseDefaults,
      caseVersions,
      open: Object.fromEntries(builder.open),
    },
    conformances,
    cases,
    types,
    skipped,
  };
}

function sorted<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** A catalog as TypeScript: what `functionCatalog` is, and what is skipped. */
function rendered({ catalog, skipped }: Emitted): {
  readonly catalog: string;
  readonly skipped: string;
} {
  const json = (value: unknown): string => `JSON.parse(${JSON.stringify(JSON.stringify(value))})`;
  const paths = sorted(
    Object.fromEntries(
      Object.entries(catalog.paths)
        .map(([k, v]) => [k, sorted(v)]),
    ),
  );
  const data = json({
    frameworks: catalog.frameworks,
    descriptors: sorted(catalog.descriptors),
    functions: sorted(
      Object.fromEntries(
        Object.entries(catalog.functions)
          .map(([k, v]) => [k, sorted(v)]),
      ),
    ),
    defaults: sorted(catalog.defaults),
    selfPath: catalog.selfPath,
    imported: sorted(catalog.imported),
    raws: sorted(catalog.raws),
    emitted: sorted(catalog.emitted),
    blocks: sorted(catalog.blocks),
    builders: sorted(catalog.builders),
    empties: sorted(catalog.empties),
    cases: sorted(catalog.cases),
    caseVersions: sorted(catalog.caseVersions),
    refines: sorted(catalog.refines),
    conforming: sorted(catalog.conforming),
    open: sorted(catalog.open),
  });
  const reasons = [...new Set(skipped.map((s) => `${s.name}: ${s.reason}`))].sort();
  return {
    catalog: `{
  ...${data},
  // Few programs name one, and there are thousands.
  get paths() { return (paths ??= ${json(paths)}); },
}`,
    skipped: `/** Functions that cannot be called, and why. */
export const skippedFunctions: readonly string[] = ${JSON.stringify(reasons, null, 1)};`,
  };
}

/** The catalog of Apple's modules. */
export function render(emitted: Emitted): string {
  const { catalog, skipped } = rendered(emitted);
  return `// AUTO-GENERATED from the SDK — do not edit.
// Regenerate: bun run scripts/gen-function-catalog.ts
import type { FunctionCatalog } from "../../src/codegen/function-catalog";

let paths: FunctionCatalog["paths"] | undefined;

export const functionCatalog: FunctionCatalog = ${catalog};

${skipped}
`;
}

/** Where the files of a library that is not Apple's are, from the one that
 *  adds it. */
export interface LibraryFiles {
  readonly dylib: string;
  readonly client?: string;
}

/** What adds a library that is not Apple's to those there are. `uses`: the
 *  others it needs. */
export function renderLibrary(
  emitted: Emitted,
  module: string,
  files: LibraryFiles,
  uses: readonly string[],
): string {
  const { catalog, skipped } = rendered(emitted);
  const beside = (path: string): string => `besideModule(import.meta.url, ${JSON.stringify(path)})`;
  return `// AUTO-GENERATED from the interface of ${module} — do not edit.
${uses.map((m) => `import "./${m}.library";\n`).join("")}import type { FunctionCatalog } from "tswift/internal/codegen/function-catalog";
import { besideModule } from "tswift/internal/native-library";
import { swift } from "tswift/internal/swiftui/swift";

let paths: FunctionCatalog["paths"] | undefined;

swift.add({
  module: ${JSON.stringify(module)},
  dylib: ${beside(files.dylib)},${files.client === undefined ? "" : `\n  client: ${beside(files.client)},`}
  catalog: ${catalog},
});

${skipped}
`;
}

/** TypeScript declarations for the catalog's functions, by file name. */
export function renderDeclarations({
  catalog,
  conformances,
  cases,
  types,
}: Emitted): Map<string, string> {
  const library = new FunctionLibrary(new SwiftRuntime(), catalog);
  const kept = keptParameters(catalog.functions, types);
  const declarations = new SwiftDeclarations({
    catalog,
    conformances,
    cases,
    types,
    kept,
    structFields: (name) => library.structFields(name),
  });
  const files = new Map(
    declarations
      .modules()
      .map((m) => [`${m}.ts`, declarations.render(m)]),
  );
  files.set(
    "_types.ts",
    `// AUTO-GENERATED from the SDK — do not edit.
import type { Conformances, KeptTypes } from "../../src/codegen/type-parameters";

/** What a library that is not Apple's has to know of the types here. */
export const keptTypes = JSON.parse(${JSON.stringify(JSON.stringify(kept))}) as KeptTypes;
/** What each type conforms to and inherits from. */
export const conformances = JSON.parse(${JSON.stringify(JSON.stringify(Object.fromEntries([...conformances].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, of]) => [name, [...of].sort()]))))}) as Conformances;
`,
  );
  // For `tests/codegen/associated-types.test.ts` to ask Swift's runtime about.
  files.set(
    "_associated.json",
    JSON.stringify(
      Object.fromEntries(
        [...types]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([name, { depths, associated }]) => [
            name,
            {
              depths,
              associated: Object.fromEntries(
                [...associated].filter(([key]) => kept.associated.includes(key)),
              ),
            },
          ]),
      ),
    ),
  );
  // As `import MapKit` does in a program that also imports SwiftUI. One can be
  // empty: `_FoundationModels_SwiftUI`.
  for (const framework of catalog.frameworks) {
    for (const overlay of swiftUIOverlay(framework))
      if (files.has(`${overlay}.ts`))
        files.set(
          `${framework}.ts`,
          `${files.get(`${framework}.ts`) ?? "// AUTO-GENERATED from the SDK — do not edit.\n"}export * from "./${overlay}";\n`,
        );
  }
  return files;
}

/** What Apple's modules have. */
export interface AppleTypes {
  readonly catalog: FunctionCatalog;
  readonly kept: KeptTypes;
  readonly conformances: Conformances;
}

/** The same for one module that is not Apple's, `own` being what all of those
 *  have. */
export function renderOwnDeclarations(
  { catalog, cases }: Emitted,
  module: string,
  { catalog: apple, kept: appleTypes, conformances: appleConformances }: AppleTypes,
  own: ReadonlyMap<string, Emitted>,
): string {
  const library = new FunctionLibrary(new SwiftRuntime(), apple);
  const all = [...own.values()]
    .map((e) => e.catalog)
    .reduce(mergeCatalogs, apple);
  const types = new Map([...own.values()].flatMap((e) => [...e.types]));
  const ours = keptParameters(
    [...own.values()]
      .map((e) => e.catalog)
      .reduce(mergeCatalogs).functions,
    types,
    appleTypes,
  );
  const kept: KeptTypes = {
    parameters: { ...appleTypes.parameters, ...ours.parameters },
    associated: ours.associated,
  };
  const conformances = new Map(
    Object.entries(appleConformances)
      .map(([name, of]) => [name, new Set(of)]),
  );
  for (const { conformances: added } of own.values())
    for (const [name, of] of added)
      conformances.set(name, new Set([...(conformances.get(name) ?? []), ...of]));
  return new SwiftDeclarations({
    catalog: all,
    added: catalog.functions,
    conformances,
    cases,
    types,
    kept,
    structFields: (name) => library.structFields(name),
    writtenWith: (name) =>
      name in apple.descriptors || name in apple.functions ? appleTypes.associated : undefined,
  }).render(module, [...own.keys()]);
}
