/** Compiling what `client-library.ts` writes: `<Module>.dylib`, and
 *  `<Module>.json`, which says which function is which. */
import { spawn } from "node:child_process";
import { cpus } from "node:os";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { interfaceOf } from "./api-frameworks";
import { ClientLibrarySource } from "./client-library";
import {
  clientIndex,
  clientSymbols,
  diagnostics,
  settle,
  type Diagnostic,
  type Settled,
} from "./client-library-build";
import { readDeclarations } from "./read-declarations";
import { interfaceTree, moduleSearch, withFeaturesOf } from "./compiler-tree";
import { compiledFunctions } from "./interface-bodies";
import { developerTool } from "./developer-tools";
import { getActiveSDKPath } from "./sdk";
import { loadImportedModules } from "./imported-names";
import { dylibSymbols } from "./symbol-catalog";

let free = Math.max(2, cpus().length - 2);
const waiting: (() => void)[] = [];

/** Run a tool, a few at a time. */
async function run(
  tool: string,
  args: readonly string[],
): Promise<{ status: number | null; output: string }> {
  if (free === 0)
    await new Promise<void>((go) => {
      waiting.push(go);
    });
  else free--;
  try {
    return await new Promise((done, fail) => {
      const process = spawn(developerTool(tool), args, { stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      for (const stream of [process.stdout, process.stderr])
        stream.on("data", (data: Buffer) => {
          output += data.toString();
        });
      process.on("error", fail);
      process.on("close", (status) => {
        done({ status, output });
      });
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
}

async function tool(name: string, args: readonly string[]): Promise<string> {
  const { status, output } = await run(name, args);
  if (status !== 0) throw new Error(`${name} failed:\n${output}`);
  return output;
}

export interface ClientBuild {
  /** The directory for the files. */
  readonly out: string;
  /** What to compile for, `arm64-apple-macos14.0`: the one the index is of
   *  first. */
  readonly targets: readonly string[];
  readonly moduleCache: string;
}

/** Build the client library of each of `modules`, and say how each went. One
 *  that needs none has no files. */
export async function buildClientLibraries(
  modules: readonly string[],
  build: ClientBuild,
  done: (said: string) => void,
): Promise<void> {
  const { imported, declarations } = await readDeclarations(modules);
  const library = await ClientLibrarySource.read(
    declarations,
    imported,
    await loadImportedModules(modules),
  );
  mkdirSync(build.out, { recursive: true });
  await Promise.all(
    modules.map(async (module) => {
      const from = Date.now();
      const said = await compileModule(library, module, build);
      done(`${module}: ${said} (${Math.round((Date.now() - from) / 1000)} s)`);
    }),
  );
}

async function compileModule(
  library: ClientLibrarySource,
  module: string,
  { out, targets, moduleCache }: ClientBuild,
): Promise<string> {
  const source = library.source(module);
  if (source.lines.length === 0) return "nothing";
  // SwiftUICore can only be imported through SwiftUI, and the standard library
  // is always there.
  const imports = [...new Set(source.imports.map((m) => (m === "SwiftUICore" ? "SwiftUI" : m)))]
    .filter((m) => !["Swift", "Builtin", "SwiftShims"].includes(m))
    .map((m) => `import ${m}`)
    .join("; ");
  const work = join(out, `.${module}`);
  mkdirSync(work, { recursive: true });
  const written = (target: string): string => join(work, `${target}.swift`);
  const options = (target: string): readonly string[] => [
    "-module-name",
    `BS_${module}`,
    "-swift-version",
    "5",
    "-suppress-warnings",
    "-diagnostic-style",
    "llvm",
    "-parse-as-library",
    "-target",
    target,
    "-sdk",
    getActiveSDKPath(),
    "-module-cache-path",
    moduleCache,
    ...moduleSearch(),
    written(target),
  ];
  const compile =
    (target: string, action: readonly string[]) =>
    async (text: string): Promise<readonly Diagnostic[]> => {
      const file = written(target);
      await Bun.write(file, text);
      const { status, output } = await run("swiftc", [...action, ...options(target)]);
      const found = diagnostics(file, output);
      if (status !== 0 && found.length === 0)
        throw new Error(`${module}: swiftc failed:\n${output.slice(-4000)}`);
      return found;
    };
  const built = (target: string): string => join(work, `${target}.dylib`);
  // A library that is not Apple's is open when this one is.
  const emit = (target: string): readonly string[] => [
    "-emit-library",
    "-wmo",
    "-Osize",
    "-o",
    built(target),
    ...(moduleSearch().length > 0 ? ["-Xlinker", "-undefined", "-Xlinker", "dynamic_lookup"] : []),
    "-Xlinker",
    "-install_name",
    "-Xlinker",
    `@rpath/${module}.dylib`,
  ];
  const settled = await Promise.all(
    targets.map(async (target): Promise<Settled> =>
      settle(
        source,
        imports,
        compile(target, emit(target)),
        await settle(source, imports, compile(target, ["-typecheck"])),
      ),
    ),
  );
  const first = settled[0]!;
  // What each function takes, asked of an interface of the library as it is of
  // Apple's: Swift 6.4.4 cannot print the code of some they are compiled from.
  const own = join(work, `${module}.swiftinterface`);
  await Promise.all([
    ...targets.map((t) => tool("strip", ["-x", built(t)])),
    tool("swiftc", [
      "-typecheck",
      "-enable-library-evolution",
      "-emit-module-interface-path",
      own,
      ...options(targets[0]!),
    ]),
  ]);
  await tool("lipo", ["-create", ...targets.map(built), "-output", join(out, `${module}.dylib`)]);
  await Bun.write(
    own,
    withFeaturesOf(
      await Bun.file(own)
        .text(),
      await Bun.file(interfaceOf(module))
        .text(),
    ),
  );
  const index = clientIndex(
    source,
    first,
    clientSymbols(dylibSymbols(built(targets[0]!))),
    await compiledFunctions(own, await interfaceTree(own)),
  );
  await Bun.write(join(out, `${module}.json`), `${JSON.stringify(index, null, 1)}\n`);
  rmSync(work, { recursive: true });
  const other = first.ways.filter((w, i) => settled.some((s) => w !== s.ways[i])).length;
  return `${first.ways.filter((w) => w !== null).length} functions, ${first.refused.size} refused${other > 0 ? `, ${other} not the same on every architecture` : ""}`;
}
