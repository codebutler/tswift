/**
 * Locating Apple's developer tools without going through the `xcrun` shims.
 *
 * `/usr/bin/dyld_info`, `/usr/bin/swift` and friends are not the tools — they
 * are shims that ask `xcrun` to find the real binary, and `xcrun` refuses with
 * "You have not agreed to the Xcode license agreements" after any Xcode update
 * until someone runs `sudo xcodebuild -license` interactively. It also insists
 * on writing a cache file into the system temp directory, which a sandboxed
 * process cannot do.
 *
 * Both failures are the SHIM's, not the tool's. The same binary inside
 * CommandLineTools runs fine. Measured 2026-09-15, after Xcode auto-updated:
 *
 *   /usr/bin/dyld_info                              → license error
 *   /Library/Developer/CommandLineTools/usr/bin/…   → works
 */
import { existsSync } from "node:fs";

/** Where a real (non-shim) copy of a developer tool lives, in preference order. */
const TOOLCHAIN_BIN_DIRS: readonly string[] = [
  "/Library/Developer/CommandLineTools/usr/bin",
  "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin",
  "/Applications/Xcode.app/Contents/Developer/usr/bin",
];

const _resolved = new Map<string, string>();

/**
 * An absolute path to `name`, preferring a real toolchain binary over the
 * `/usr/bin` shim.
 *
 * Falls back to the bare name — and therefore to the shim — when no toolchain
 * copy exists, because a shim that works is better than no tool at all. The
 * caller still has to handle failure; this only removes the failure mode that
 * is nobody's fault but the shim's.
 */
export function developerTool(name: string): string {
  const hit = _resolved.get(name);
  if (hit !== undefined) return hit;
  for (const dir of TOOLCHAIN_BIN_DIRS) {
    const candidate = `${dir}/${name}`;
    if (existsSync(candidate)) {
      _resolved.set(name, candidate);
      return candidate;
    }
  }
  _resolved.set(name, name);
  return name;
}
