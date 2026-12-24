/**
 * ObjC Framework Auto-Discovery
 *
 * Enumerates ObjC classes belonging to a system framework via the runtime.
 * Replaces hand-maintained per-framework class lists.
 *
 * Public API:
 *   - resolveFrameworkBinaryPath(name): string | null
 *   - discoverFrameworkClasses(name): string[]
 *
 * Internals: uses `objc_copyClassNamesForImage` keyed on the framework's
 * link-time path. macOS 12+ merges system frameworks into the dyld shared
 * cache, so the on-disk binary may not be a real Mach-O. The link-time
 * path string (e.g. "/System/Library/Frameworks/CoreLocation.framework/CoreLocation")
 * is what `objc_copyClassNamesForImage` keys against, NOT the on-disk
 * artifact. After a `dlopen`, dyld registers the image under that
 * canonical path. If the direct lookup returns 0, we fall back to scanning
 * `_dyld_image_count` / `_dyld_get_image_name` (both in
 * `/usr/lib/system/libdyld.dylib`, accessible via libSystem.B.dylib once
 * loaded with RTLD_GLOBAL) to find the framework by suffix.
 */

import { CString, dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { existsSync } from "node:fs";

function cstr(s: string): Buffer {
  return Buffer.from(s + "\0");
}

const readCStr = (p: bigint): string =>
  p === 0n ? "" : new CString(Number(p) as Pointer).toString();

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_copyClassNamesForImage: { args: [FFIType.cstring, FFIType.ptr], returns: FFIType.u64 },
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  class_isMetaClass: { args: [FFIType.u64], returns: FFIType.bool },
});

const libdl = dlopen("libdl.dylib", {
  dlopen: { args: [FFIType.cstring, FFIType.i32], returns: FFIType.u64 },
  free: { args: [FFIType.u64], returns: FFIType.void },
});

// Pull libdyld via libSystem (which always re-exports dyld). _dyld_image_count
// and _dyld_get_image_name live there.
const libSystem = dlopen("/usr/lib/libSystem.B.dylib", {
  _dyld_image_count: { args: [], returns: FFIType.u32 },
  _dyld_get_image_name: { args: [FFIType.u32], returns: FFIType.u64 },
});

const RTLD_NOW = 0x2;

/**
 * Resolve the canonical link-time path for a system framework.
 *
 * Tries the flat path first (modern frameworks), then falls back to
 * `Versions/C/<Name>` and `Versions/A/<Name>` for versioned frameworks
 * such as Foundation, AppKit, CoreGraphics. Returns the path string
 * intended to be passed to `dlopen` and `objc_copyClassNamesForImage`,
 * even if the on-disk file does not exist (the dyld shared cache may
 * have absorbed it).
 */
// Pseudo-framework names that map to non-framework dylibs. The most
// important is `ObjCRuntime` -> /usr/lib/libobjc.A.dylib which exposes
// NSObject and NSProxy — they live in libobjc, NOT in any .framework
// directory, so a vanilla framework sweep misses them entirely.
const NON_FRAMEWORK_IMAGES: Record<string, string> = {
  ObjCRuntime: "/usr/lib/libobjc.A.dylib",
};

export function resolveFrameworkBinaryPath(name: string): string | null {
  if (name in NON_FRAMEWORK_IMAGES) {
    // System dylibs like libobjc.A.dylib live in the dyld shared cache
    // on macOS 12+ and may not exist on disk. dlopen and
    // objc_copyClassNamesForImage both resolve them via dyld, so
    // return the path verbatim without existsSync gating.
    return NON_FRAMEWORK_IMAGES[name];
  }
  const candidates = [
    `/System/Library/Frameworks/${name}.framework/${name}`,
    `/System/Library/Frameworks/${name}.framework/Versions/C/${name}`,
    `/System/Library/Frameworks/${name}.framework/Versions/A/${name}`,
  ];
  // Prefer one whose directory exists on-disk; the binary itself may be
  // shared-cache-resident and missing from /System/Library.
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  // Fall back to the flat path even if not on disk — dyld will resolve it
  // from the shared cache.
  const flatDirExists = existsSync(`/System/Library/Frameworks/${name}.framework`);
  return flatDirExists ? candidates[0] : null;
}

const _loadedFrameworks = new Set<string>();

function ensureFrameworkLoaded(path: string): bigint {
  if (_loadedFrameworks.has(path)) return 1n;
  const handle = libdl.symbols.dlopen(cstr(path), RTLD_NOW) as bigint;
  if (handle !== 0n) _loadedFrameworks.add(path);
  return handle;
}

/**
 * Returns the canonical image name for a loaded framework by scanning
 * dyld's image list and matching by suffix. macOS 12+ frequently rewrites
 * the image name (e.g. dropping `Versions/A/`) when materializing from
 * the shared cache, so the path we passed to `dlopen` may not be the
 * key `objc_copyClassNamesForImage` expects.
 */
function findCanonicalImageName(name: string): string | null {
  const count = libSystem.symbols._dyld_image_count() as number;
  const suffixes = [
    `/${name}.framework/${name}`,
    `/${name}.framework/Versions/A/${name}`,
    `/${name}.framework/Versions/C/${name}`,
  ];
  for (let i = 0; i < count; i++) {
    const namePtr = libSystem.symbols._dyld_get_image_name(i) as bigint;
    if (namePtr === 0n) continue;
    const imageName = readCStr(namePtr);
    for (const sfx of suffixes) {
      if (imageName.endsWith(sfx)) return imageName;
    }
  }
  return null;
}

function classNamesForImage(imagePath: string): string[] {
  const countBuf = new Uint32Array(1);
  const arrPtr = libobjc.symbols.objc_copyClassNamesForImage(
    cstr(imagePath),
    ptr(countBuf),
  ) as bigint;
  const count = countBuf[0];
  if (arrPtr === 0n || count === 0) return [];

  const ab = toArrayBuffer(Number(arrPtr) as Pointer, 0, count * 8);
  const ptrs = new BigUint64Array(ab);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const namePtr = ptrs[i];
    if (namePtr === 0n) continue;
    names.push(readCStr(namePtr));
  }
  // The returned array is malloc'd; free it.
  libdl.symbols.free(arrPtr);
  return names;
}

/**
 * Walk dyld images and return any image whose path indicates a sub-framework
 * of `name` (under `<Name>.framework/Frameworks/`).
 */
function relatedImageNames(name: string): string[] {
  const count = libSystem.symbols._dyld_image_count() as number;
  const out: string[] = [];
  const directPatterns = [
    `/${name}.framework/${name}`,
    `/${name}.framework/Versions/A/${name}`,
    `/${name}.framework/Versions/C/${name}`,
  ];
  const subFwPattern = `/${name}.framework/Frameworks/`;
  for (let i = 0; i < count; i++) {
    const namePtr = libSystem.symbols._dyld_get_image_name(i) as bigint;
    if (namePtr === 0n) continue;
    const imageName = readCStr(namePtr);
    let related = false;
    for (const sfx of directPatterns) {
      if (imageName.endsWith(sfx)) {
        related = true;
        break;
      }
    }
    if (!related && imageName.includes(subFwPattern)) related = true;
    if (related) out.push(imageName);
  }
  return out;
}

/** The classes in a framework's library, and in those of the frameworks inside
 *  it. One that its headers declare can be in a library elsewhere, which is
 *  for `introspect.ts` to ask about. */
export function discoverFrameworkClasses(name: string): string[] {
  const path = resolveFrameworkBinaryPath(name);
  if (path === null) return [];

  ensureFrameworkLoaded(path);

  const collected = new Set<string>();
  if (name in NON_FRAMEWORK_IMAGES) {
    // Non-framework dylib (e.g. libobjc.A.dylib): bypass the
    // framework-suffix matching used by relatedImageNames /
    // findCanonicalImageName and ask objc directly for the classes
    // registered to this image. The path in NON_FRAMEWORK_IMAGES IS
    // the canonical key — no fallback dance needed.
    for (const cls of classNamesForImage(path)) collected.add(cls);
  } else {
    // Direct image + sub-framework images.
    for (const img of relatedImageNames(name)) {
      for (const cls of classNamesForImage(img)) collected.add(cls);
    }
    if (collected.size === 0) {
      const canonical = findCanonicalImageName(name);
      if (canonical !== null) {
        for (const cls of classNamesForImage(canonical)) collected.add(cls);
      }
    }
  }

  const out: string[] = [];
  for (const cls of collected) {
    if (cls.startsWith("_") || cls.startsWith(".")) continue;
    const clsPtr = libobjc.symbols.objc_getClass(cstr(cls)) as bigint;
    if (clsPtr === 0n) continue;
    if (libobjc.symbols.class_isMetaClass(clsPtr) as boolean) continue;
    out.push(cls);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

// ─── CLI ────────────────────────────────────────────────────────────────────

if (import.meta.main) {
  const fw = process.argv[2];
  if (!fw) {
    console.error("Usage: bun run src/objc/fw-discovery.ts <FrameworkName>");
    process.exit(1);
  }
  const path = resolveFrameworkBinaryPath(fw);
  if (path === null) {
    console.error(`Framework not found: ${fw}`);
    process.exit(1);
  }
  console.log(`Framework path: ${path}`);
  const classes = discoverFrameworkClasses(fw);
  console.log(`Discovered ${classes.length} public classes:`);
  for (const c of classes) console.log(`  ${c}`);
}
