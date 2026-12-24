/**
 * What is where in Apple's SDK: the SDK itself, the interface of a Swift
 * module, the modules it adds to others, and which modules are C.
 *
 * All of it is a matter of files and their names. Nothing here reads Swift.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

/** Machine triples we look for, in priority order. First hit wins per framework. */
const ARCH_VARIANTS = ["arm64e-apple-macos", "arm64-apple-macos", "x86_64-apple-macos"];

/** A Swift library that is not Apple's. */
export interface OwnLibrary {
  /** Its `.swiftinterface`. */
  readonly interface: string;
  readonly dylib: string;
}

/** Those there are, by module. */
export const ownLibraries = new Map<string, OwnLibrary>();

/** Where a module's Swift interface is, or null for one that is not Swift. */
export function swiftInterface(module: string): string | null {
  const own = ownLibraries.get(module);
  if (own) return own.interface;
  const sdk = getActiveSDKPath();
  return (
    (findFrameworkInterface(module, sdk) ?? findStdlibAdjacentInterface(module, sdk))
      ?.interfacePath ?? null
  );
}

/** The modules Swift adds when a program imports `module` and another. */
export function crossImportOverlays(module: string): string[] {
  const directory = findFrameworkModulesDir(module, getActiveSDKPath());
  return directory === undefined ? [] : discoverCrossImportOverlays(directory, module);
}

// -----------------------------------------------------------------------------
// Interface / dylib lookup
// -----------------------------------------------------------------------------

interface FrameworkInterfaceInfo {
  interfacePath: string;
  dylibPath: string;
  /** The `Modules/` directory — used to discover cross-import overlays. */
  modulesDir: string;
}

/** Search order for framework roots inside the SDK. */
export function frameworkSearchRoots(sdk: string): string[] {
  return [
    `${sdk}/System/Library/Frameworks`,
    `${sdk}/System/Library/PrivateFrameworks`,
    `${sdk}/System/iOSSupport/System/Library/Frameworks`,
  ];
}

export function findFrameworkInterface(
  name: string,
  sdk: string,
): FrameworkInterfaceInfo | undefined {
  for (const root of frameworkSearchRoots(sdk)) {
    const fwRoot = `${root}/${name}.framework`;
    if (!existsSync(fwRoot)) continue;

    // Modules live at either Versions/A/Modules or Modules (older layouts).
    const candidates = [`${fwRoot}/Versions/A/Modules`, `${fwRoot}/Modules`];
    for (const modulesDir of candidates) {
      const swiftmodule = `${modulesDir}/${name}.swiftmodule`;
      if (!existsSync(swiftmodule)) continue;
      for (const arch of ARCH_VARIANTS) {
        const iface = `${swiftmodule}/${arch}.swiftinterface`;
        if (existsSync(iface)) {
          return {
            interfacePath: iface,
            dylibPath: `${fwRoot}/${name}`,
            modulesDir,
          };
        }
      }
    }
  }
  return undefined;
}

/**
 * Locate a framework's Modules/ directory without requiring a Swift interface.
 * Used for cross-import overlay discovery on ObjC-only frameworks like MapKit.
 */
export function findFrameworkModulesDir(name: string, sdk: string): string | undefined {
  for (const root of frameworkSearchRoots(sdk)) {
    const candidates = [
      `${root}/${name}.framework/Versions/A/Modules`,
      `${root}/${name}.framework/Modules`,
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
  }
  return undefined;
}

export function findStdlibAdjacentInterface(
  name: string,
  sdk: string,
): FrameworkInterfaceInfo | undefined {
  // Swift stdlib-adjacent modules: look at the /usr/lib/swift layout.
  // These live in the SDK as `<sdk>/usr/lib/swift/<name>.swiftmodule`.
  const candidates = [
    `${sdk}/usr/lib/swift/${name}.swiftmodule`,
    `/usr/lib/swift/${name}.swiftmodule`,
  ];
  for (const moduleDir of candidates) {
    if (!existsSync(moduleDir)) continue;
    for (const arch of ARCH_VARIANTS) {
      const iface = `${moduleDir}/${arch}.swiftinterface`;
      if (existsSync(iface)) {
        const dylib = `/usr/lib/swift/libswift${name}.dylib`;
        return {
          interfacePath: iface,
          dylibPath: dylib,
          modulesDir: dirname(moduleDir),
        };
      }
    }
  }
  return undefined;
}

// -----------------------------------------------------------------------------
// Cross-import overlays
// -----------------------------------------------------------------------------

/**
 * Discover cross-import overlays for a framework. Xcode ships these as
 * `<Name>.swiftcrossimport/<OtherModule>.swiftoverlay`, a tiny YAML-ish file
 * pointing at one or more overlay module names.
 *
 * For `MapKit.framework`:
 *   Modules/MapKit.swiftcrossimport/SwiftUI.swiftoverlay →
 *     modules:
 *       - name: _MapKit_SwiftUI
 */
export function discoverCrossImportOverlays(modulesDir: string, frameworkName: string): string[] {
  const crossImportDir = `${modulesDir}/${frameworkName}.swiftcrossimport`;
  if (!existsSync(crossImportDir)) return [];

  const overlays: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(crossImportDir);
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.endsWith(".swiftoverlay")) continue;
    const path = join(crossImportDir, entry);
    try {
      const st = statSync(path);
      if (!st.isFile()) continue;
      const text = readFileSync(path, "utf8");
      overlays.push(...parseOverlayModuleNames(text));
    } catch {
      // Skip unreadable overlays — not fatal.
    }
  }

  return overlays;
}

/**
 * Parse module names out of a `.swiftoverlay` YAML file. Format is very
 * stable — a `modules:` sequence of `- name: Foo` entries — but we accept
 * any `name: <ident>` inside the file to avoid a YAML dependency.
 */
function parseOverlayModuleNames(text: string): string[] {
  const names: string[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const m = /^(?:-\s*)?name:\s*([_A-Za-z][_A-Za-z0-9]*)\s*$/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

// -----------------------------------------------------------------------------
// SDK path resolution
// -----------------------------------------------------------------------------

let cachedSdkPath: string | undefined;

/**
 * The SDK that code is generated from, whichever is installed or selected.
 *
 * The exact version, because the major one is not enough: 27.3 declares
 * SwiftUI's overloads in another order than 27.2, and names generated for
 * overloads that would otherwise clash depend on the order. CI's image moved to
 * 27.3 on its own and stopped type-checking (2026-12-22).
 *
 * Moving to another is a deliberate act: change this, take the `swift-source`
 * of the same version, generate everything again and run every test.
 */
export const PINNED_SDK_VERSION = "27.2";

/** Where the macOS SDK with exactly this version is, in the Command Line Tools
 *  or in any Xcode in /Applications. Names do not say: `MacOSX.sdk` and
 *  `MacOSX27.sdk` are whichever one that Xcode has. */
export function findSdk(version: string, root = "/"): string | undefined {
  const entries = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).toSorted() : []);
  const applications = join(root, "Applications");
  const tools = join(root, "Library/Developer/CommandLineTools/SDKs");
  return [
    ...entries(tools).map((name) => join(tools, name)),
    ...entries(applications)
      .filter((name) => name.startsWith("Xcode"))
      .map((name) =>
        join(
          applications,
          name,
          "Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
        ),
      ),
  ].find((sdk) => sdkVersion(sdk) === version);
}

/** Which version the SDK at this path is. */
export function sdkVersion(sdk: string): string | undefined {
  const settings = join(sdk, "SDKSettings.json");
  return existsSync(settings)
    ? (JSON.parse(readFileSync(settings, "utf8")) as { Version?: string }).Version
    : undefined;
}

/** The pinned SDK, or, with a warning, the one `xcrun` has. */
export function getActiveSDKPath(): string {
  if (cachedSdkPath) return cachedSdkPath;
  const pinned = findSdk(PINNED_SDK_VERSION);
  if (pinned) return (cachedSdkPath = pinned);

  const result = spawnSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], { encoding: "utf8" });
  const path = result.status === 0 ? result.stdout.trim() : "";
  if (!path || !existsSync(path)) {
    throw new Error(
      `No macOS SDK found. tswift needs ${PINNED_SDK_VERSION}, from Xcode or the Command Line Tools ${PINNED_SDK_VERSION}.`,
    );
  }
  console.warn(
    `tswift: macOS SDK ${PINNED_SDK_VERSION} is not installed; using ${sdkVersion(path) ?? "an unknown version"} (${path}). ` +
      `Some generated names may differ. Xcode ${PINNED_SDK_VERSION} in /Applications has the right one, next to any other.`,
  );
  return (cachedSdkPath = path);
}

/** Whether a module with no Swift interface is a Clang module. */
export type ClangModuleCheck = (module: string) => boolean;

/** A module is a Clang module when a module map in the pinned SDK declares
 *  it: a framework's `Modules/module.modulemap`, or a `module Name` entry in
 *  one of the SDK's top-level maps (`usr/include`, the Swift shims). */
export function sdkClangModuleCheck(): ClangModuleCheck {
  let maps: string | null = null;
  const cache = new Map<string, boolean>();
  return (module) => {
    const hit = cache.get(module);
    if (hit !== undefined) return hit;
    const sdk = getActiveSDKPath();
    if (maps === null) {
      const files: string[] = [];
      for (const dir of [join(sdk, "usr/include"), join(sdk, "usr/lib/swift/shims")]) {
        if (!existsSync(dir)) continue;
        for (const f of readdirSync(dir)) {
          if (f.endsWith(".modulemap")) files.push(join(dir, f));
        }
      }
      maps = files
        .map((f) => readFileSync(f, "utf8"))
        .join("\n");
    }
    const result =
      existsSync(
        join(sdk, `System/Library/Frameworks/${module}.framework/Modules/module.modulemap`),
      ) || new RegExp(`^\\s*(?:explicit\\s+|framework\\s+)*module\\s+${module}\\b`, "m").test(maps);
    cache.set(module, result);
    return result;
  };
}

// -----------------------------------------------------------------------------
// fs helpers
// -----------------------------------------------------------------------------

export function fileExistsAsLink(path: string): boolean {
  try {
    // existsSync already follows symlinks — this extra check catches broken
    // symlinks which existsSync returns false for but lstat still finds.
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
