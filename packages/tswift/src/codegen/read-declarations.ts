import { Declarations } from "./declarations";
import { importedModules } from "./imported-modules";
import { loadImportedModules, type ImportedNames } from "./imported-names";
import { ownLibraries } from "./sdk";

/** What `modules` declare, and what they mention of others. */
export async function readDeclarations(
  modules: readonly string[],
): Promise<{ readonly imported: ImportedNames; readonly declarations: Declarations }> {
  const others = await importedModules(modules);
  const imported = await loadImportedModules(others);
  // A symbol can call a module something else, `SwiftUICore` being `SwiftUI`,
  // so what a library mentions does not say where to look.
  const more = modules.some((m) => ownLibraries.has(m)) ? others : [];
  return { imported, declarations: await Declarations.read([...modules, ...more], imported) };
}
