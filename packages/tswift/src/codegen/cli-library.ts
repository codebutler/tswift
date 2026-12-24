#!/usr/bin/env bun
/**
 * `tswift`: TypeScript for a Swift library that is not Apple's.
 *
 *   tswift Kit.swiftinterface libKit.dylib [More.swiftinterface libMore.dylib …] --out src/swift
 *
 * writes `Kit.ts`, to import as `generated/api/SwiftUI` is, and what it needs:
 * `Kit.library.ts`, and `Kit.client.dylib` when the library has functions or
 * default arguments that Swift compiles into their callers. The dylib stays
 * where it is.
 *
 * Swift writes the interface of a library built with
 * `-enable-library-evolution -emit-module-interface`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { functionCatalog } from "../../generated/api/_functions";
import { conformances, keptTypes } from "../../generated/api/_types";
import { buildCatalog, renderLibrary, renderOwnDeclarations, withoutInherited } from "./catalog";
import { buildClientLibraries } from "./client-library-compile";
import { interfaceFlag, interfaceTree } from "./compiler-tree";
import { developerTool } from "./developer-tools";
import { ownLibraries } from "./sdk";

export interface LibraryInput {
  readonly interface: string;
  readonly dylib: string;
}

/** What an interface is of. The name becomes a file's. */
export function moduleOf(source: string): string {
  const module = interfaceFlag(source, "-module-name");
  if (module === undefined || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(module))
    throw new Error(`an interface of ${module ?? "no module"}, which is not a module's name`);
  return module;
}

/** What to compile a client library for: what the library itself is for. */
export function systemOf(source: string): string {
  const system = interfaceFlag(source, "-target")
    ?.split("-")
    .slice(1)
    .join("-");
  if (system === undefined || !/^apple-macosx?[\d.]*$/.test(system))
    throw new Error(`an interface for ${system ?? "no system"}, not for macOS`);
  return system;
}

function targetsOf({ dylib }: LibraryInput, source: string): string[] {
  const system = systemOf(source);
  const run = spawnSync(developerTool("lipo"), ["-archs", dylib], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`lipo failed: ${run.stderr || run.error?.message}`);
  return (
    run.stdout
      .trim()
      .split(" ")
      .map((architecture) => `${architecture}-${system}`)
  );
}

/** Write the TypeScript for each library to `out`. */
export async function describeLibraries(
  libraries: readonly LibraryInput[],
  out: string,
  log: (said: string) => void,
): Promise<void> {
  const inputs = libraries.map((l): LibraryInput => ({
    interface: resolve(l.interface),
    dylib: resolve(l.dylib),
  }));
  const modules = inputs.map((library) => {
    const source = readFileSync(library.interface, "utf8");
    const module = moduleOf(source);
    ownLibraries.set(module, library);
    return { module, library, targets: targetsOf(library, source) };
  });
  const own = modules.map((m) => m.module);
  mkdirSync(out, { recursive: true });
  const work = join(out, ".client");
  try {
    await Promise.all(
      modules.map(({ module, targets }) =>
        buildClientLibraries(
          [module],
          { out: work, targets, moduleCache: join(tmpdir(), "tswift-modules") },
          log,
        ),
      ),
    );
    const catalogs = new Map(
      await Promise.all(
        modules.map(
          async ({ module }) =>
            [
              module,
              await buildCatalog([module], functionCatalog, (m) => join(work, `${m}.json`)),
            ] as const,
        ),
      ),
    );
    for (const { module, library } of modules) {
      const emitted = withoutInherited(catalogs.get(module)!, [
        functionCatalog,
        ...[...catalogs.values()].map((c) => c.catalog),
      ]);
      const client = existsSync(join(work, `${module}.dylib`))
        ? `./${module}.client.dylib`
        : undefined;
      if (client !== undefined) renameSync(join(work, `${module}.dylib`), join(out, client));
      const uses = (await interfaceTree(library.interface)).items.flatMap(
        ({ module_path: path }) =>
          path !== undefined && path[0] !== module && own.includes(path[0]!) ? [path[0]!] : [],
      );
      const dylib = relative(out, library.dylib);
      writeFileSync(
        join(out, `${module}.library.ts`),
        renderLibrary(
          emitted,
          module,
          {
            dylib: dylib.startsWith(".") ? dylib : `./${dylib}`,
            ...(client === undefined ? {} : { client }),
          },
          uses,
        ),
      );
      writeFileSync(
        join(out, `${module}.ts`),
        renderOwnDeclarations(
          emitted,
          module,
          { catalog: functionCatalog, kept: keptTypes, conformances },
          catalogs,
        ),
      );
      const count = Object.values(emitted.catalog.functions)
        .flatMap((f) =>
          Object.values(f)
            .flat(),
        ).length;
      log(`${module}: ${count} functions, ${emitted.skipped.length} skipped`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" } },
  });
  if (values.out === undefined || positionals.length === 0 || positionals.length % 2 !== 0) {
    console.error(
      "usage: tswift <Module.swiftinterface> <library.dylib> [<Module.swiftinterface> <library.dylib> …] --out <directory>",
    );
    process.exit(1);
  }
  const libraries = positionals.flatMap((path, i) =>
    i % 2 === 0 ? [{ interface: path, dylib: positionals[i + 1]! }] : [],
  );
  await describeLibraries(libraries, resolve(values.out), (said) => {
    console.log(said);
  });
}
