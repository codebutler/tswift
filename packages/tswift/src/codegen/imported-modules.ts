/** Which C and Objective-C modules interfaces take types from. */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { interfaceOf } from "./api-frameworks";
import { interfaceTree } from "./compiler-tree";
import { getActiveSDKPath, sdkClangModuleCheck, swiftInterface } from "./sdk";

/** The modules `frameworks` can have a C or Objective-C type of: those they
 *  import, and the frameworks they name, since an interface writes the module
 *  before each type. */
export async function importedModules(frameworks: readonly string[]): Promise<string[]> {
  const inSdk = sdkClangModuleCheck();
  const isClang = (module: string): boolean =>
    inSdk(module) ||
    existsSync(join(getActiveSDKPath(), "usr/include", module, "module.modulemap"));
  const own = new Set<string>();
  const out = new Set<string>();
  const directory = join(getActiveSDKPath(), "System/Library/Frameworks");
  const known = readdirSync(directory).flatMap((f) =>
    existsSync(join(directory, f, "Modules/module.modulemap"))
      ? [f.slice(0, f.lastIndexOf("."))]
      : [],
  );
  // All at once: the compiler takes seconds for each.
  const trees = await Promise.all(
    frameworks.map(async (f) => [f, await interfaceTree(interfaceOf(f))] as const),
  );
  for (const [framework, { items, source }] of trees) {
    for (const item of items) {
      const module = item._kind === "import_decl" ? item.module_path?.[0] : undefined;
      if (module === undefined) continue;
      // One that is both is written in Swift on top of its own C module.
      if (module === framework) own.add(module);
      if (isClang(module)) out.add(module);
    }
    for (const module of known)
      if (source.includes(`${module}::`) || source.includes(`${module}.`)) out.add(module);
  }
  return (
    [...out]
      .filter((m) => own.has(m) || swiftInterface(m) === null || !frameworks.includes(m))
      .sort()
  );
}
