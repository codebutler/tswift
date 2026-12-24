import { dlopen, FFIType } from "bun:ffi";

const libdl = dlopen("/usr/lib/libdl.dylib", {
  dlopen: { args: [FFIType.cstring, FFIType.i32], returns: FFIType.u64 },
  dlsym: { args: [FFIType.u64, FFIType.cstring], returns: FFIType.u64 },
});

function cstr(s: string): Buffer {
  return Buffer.from(s + "\0");
}

const RTLD_LAZY = 1;
const RTLD_GLOBAL = 8;
/**
 * `RTLD_DEFAULT` from `<dlfcn.h>`: search every image already loaded into
 * the process, in load order. Every dylib this helper opens uses
 * `RTLD_GLOBAL`, so their symbols are reachable this way without knowing
 * which handle they came from.
 *
 * Needed for symbols whose owning image is not addressable by framework
 * name — a protocol declared in a plain `.dylib`, for instance, where
 * `openFramework` has no path to try.
 */
export const RTLD_DEFAULT = -2n;

/**
 * Module-name → stdlib-adjacent dylib path mapping. These modules don't
 * live in `/System/Library/Frameworks/<Name>.framework/<Name>` — they sit
 * next to libswiftCore in `/usr/lib/swift/`. Anything in this table is
 * routed there by `openFramework`; anything not in the table goes through
 * the standard framework lookup paths.
 */
const STDLIB_DYLIB_PATHS: Record<string, string> = {
  Swift: "/usr/lib/swift/libswiftCore.dylib",
  SwiftShims: "/usr/lib/swift/libswiftCore.dylib",
  _Concurrency: "/usr/lib/swift/libswift_Concurrency.dylib",
  Observation: "/usr/lib/swift/libswiftObservation.dylib",
};

export class DlsymHelper {
  private handles = new Map<string, bigint>();
  private overlayMisses = new Set<string>();

  openFramework(name: string): bigint {
    const cached = this.handles.get(name);
    if (cached) return cached;

    // "Swift" / "SwiftShims" / "Observation" / "_Concurrency" don't live
    // in `/System/Library/Frameworks/<Name>.framework/<Name>`; they sit
    // next to libswiftCore in `/usr/lib/swift/`. Route them there so
    // every caller can say `openFramework(moduleName)` uniformly without
    // special-casing the stdlib.
    const stdlibDylib = STDLIB_DYLIB_PATHS[name];
    if (stdlibDylib !== undefined) {
      const handle = this.open(stdlibDylib);
      this.handles.set(name, handle);
      return handle;
    }

    // Try standard framework paths (macOS)
    const paths = [
      `/System/Library/Frameworks/${name}.framework/${name}`,
      `/System/Library/Frameworks/${name}.framework/Versions/A/${name}`,
    ];

    for (const path of paths) {
      const handle = libdl.symbols.dlopen(cstr(path), RTLD_LAZY | RTLD_GLOBAL) as bigint;
      if (handle !== 0n) {
        this.handles.set(name, handle);
        return handle;
      }
    }
    throw new Error(`Framework not found: ${name}`);
  }

  /**
   * The Swift overlay image for a module, or null when the module has none.
   *
   * A framework whose Swift API is an overlay keeps that code outside the
   * framework bundle, in `/usr/lib/swift/libswift<Module>.dylib` (the
   * `-lswift<Module>` autolink name). `UniformTypeIdentifiers.UTType` is one:
   * its `$s22UniformTypeIdentifiers6UTTypeVMa` is exported by the overlay, and
   * the framework binary holds only the ObjC class `UTType`. Whether a module
   * has an overlay is answered by dlopen, not by a list.
   */
  openSwiftOverlay(name: string): bigint | null {
    const key = `overlay:${name}`;
    if (this.overlayMisses.has(key)) return null;
    const cached = this.handles.get(key);
    if (cached) return cached;
    const handle = libdl.symbols.dlopen(
      cstr(`/usr/lib/swift/libswift${name}.dylib`),
      RTLD_LAZY | RTLD_GLOBAL,
    ) as bigint;
    if (handle === 0n) {
      this.overlayMisses.add(key);
      return null;
    }
    this.handles.set(key, handle);
    return handle;
  }

  /**
   * Make a dylib reachable by MODULE name.
   *
   * `openFramework` knows framework bundles and the stdlib-adjacent dylibs.
   * A Swift module that is neither — a compiled test fixture, or any library a
   * caller ships themselves — has no discoverable path, so the caller supplies
   * one and it is cached under the module name that mangled symbols will use.
   */
  registerModule(name: string, path: string): bigint {
    const handle = this.open(path);
    this.handles.set(name, handle);
    return handle;
  }

  open(path: string): bigint {
    const cached = this.handles.get(path);
    if (cached) return cached;
    const handle = libdl.symbols.dlopen(cstr(path), RTLD_LAZY | RTLD_GLOBAL) as bigint;
    if (handle === 0n) throw new Error(`Failed to open: ${path}`);
    this.handles.set(path, handle);
    return handle;
  }

  /**
   * Resolve a symbol without naming its image. Equivalent to
   * `dlsym(RTLD_DEFAULT, name)`. Returns 0n when no loaded image exports it.
   */
  resolveGlobal(symbolName: string): bigint {
    return this.resolve(RTLD_DEFAULT, symbolName);
  }

  resolve(handle: bigint, symbolName: string): bigint {
    return libdl.symbols.dlsym(handle, cstr(symbolName)) as bigint;
  }

  resolveOrThrow(handle: bigint, symbolName: string): bigint {
    const addr = this.resolve(handle, symbolName);
    if (addr === 0n) throw new Error(`Symbol not found: ${symbolName}`);
    return addr;
  }
}
