import type { CatalogFunction, FunctionCatalog, OpenClass } from "../codegen/function-catalog";

type Functions = FunctionCatalog["functions"];

/** The functions of both: a library also has functions of others' types. */
function both(base: Functions, added: Functions): Functions {
  const out: Record<string, Readonly<Record<string, readonly CatalogFunction[]>>> = { ...base };
  for (const [context, functions] of Object.entries(added)) {
    const own = { ...out[context] };
    for (const [name, overloads] of Object.entries(functions))
      own[name] = [...(own[name] ?? []), ...overloads];
    out[context] = own;
  }
  return out;
}

/** A library can add members to a class of another's. */
function bothOpen(
  base: FunctionCatalog["open"],
  added: FunctionCatalog["open"],
): FunctionCatalog["open"] {
  const out: Record<string, OpenClass> = { ...base };
  for (const [name, { closed, final }] of Object.entries(added)) {
    out[name] = {
      closed: { ...closed, ...out[name]?.closed },
      final: [...(out[name]?.final ?? []), ...final],
    };
  }
  return out;
}

/** What `base` has and a library adds to it. What both say of a type that is
 *  not the library's, `base` knows more of. */
export function mergeCatalogs(base: FunctionCatalog, added: FunctionCatalog): FunctionCatalog {
  let paths: FunctionCatalog["paths"] | undefined;
  return {
    frameworks: [...base.frameworks, ...added.frameworks],
    descriptors: { ...added.descriptors, ...base.descriptors },
    functions: both(base.functions, added.functions),
    defaults: { ...base.defaults, ...added.defaults },
    // Few programs name one, and there are thousands.
    get paths() {
      return (paths ??= both(base.paths, added.paths));
    },
    selfPath: base.selfPath ?? added.selfPath,
    imported: { ...added.imported, ...base.imported },
    raws: { ...added.raws, ...base.raws },
    emitted: { ...added.emitted, ...base.emitted },
    blocks: { ...added.blocks, ...base.blocks },
    builders: { ...added.builders, ...base.builders },
    cases: { ...added.cases, ...base.cases },
    caseVersions: { ...added.caseVersions, ...base.caseVersions },
    empties: { ...added.empties, ...base.empties },
    refines: { ...added.refines, ...base.refines },
    conforming: {
      ...base.conforming,
      ...Object.fromEntries(
        Object.entries(added.conforming)
          .map(([type, all]) => [type, [...new Set([...(base.conforming[type] ?? []), ...all])]]),
      ),
    },
    open: bothOpen(base.open, added.open),
  };
}
