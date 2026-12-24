import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where our own libraries are: `trampoline/` beside this file, or
 *  `Contents/Frameworks` in an app `@tswift/package-app` made, whose modules
 *  are inside its executable. */
function native(path: string): string {
  return import.meta.url.startsWith("file:///$bunfs/")
    ? join(dirname(process.execPath), "../Frameworks", path)
    : new URL(`./trampoline/${path}`, import.meta.url).pathname;
}

export const NATIVE_LIBRARIES = ["libtrampoline.dylib", "libswiftui_adapters.dylib"] as const;

export function nativeLibrary(name: (typeof NATIVE_LIBRARIES)[number]): string {
  return native(name);
}

/** A library beside a program's own files: `path` from `module`, which is
 *  `import.meta.url`, or in an app `Contents/Frameworks`. */
export function besideModule(module: string, path: string): string {
  return module.startsWith("file:///$bunfs/")
    ? native(basename(path))
    : fileURLToPath(new URL(path, module));
}

/** What Apple ships of a module only as source, compiled, or its index. */
export function clientLibrary(module: string, kind: "dylib" | "json" = "dylib"): string {
  return native(`client/${module}.${kind}`);
}

/** The list of modules that have one, which is written when all are built. */
export function clientModules(): string {
  return native("client/modules.json");
}
