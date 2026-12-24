#!/usr/bin/env bun
/**
 * Build the native libraries afresh, for both architectures, before the package
 * is packed, and copy the README and the licence, which are the repository's. The
 * rest of it is TypeScript, which Bun runs as it is.
 *
 * `prepack` in package.json runs this.
 */

import { copyFileSync, existsSync, statSync } from "fs";
import { join, relative } from "path";
import { $ } from "bun";
import {
  clientLibrary,
  clientModules,
  NATIVE_LIBRARIES,
  nativeLibrary,
} from "../src/native-library";

const ROOT = new URL("..", import.meta.url).pathname;
const TRAMPOLINE_DIR = join(ROOT, "src/trampoline");

function die(msg: string, code = 1): never {
  console.error(`build-dist: ${msg}`);
  process.exit(code);
}

async function main() {
  if (process.platform !== "darwin") {
    die("tswift is for macOS, and is built there.");
  }

  for (const name of ["README.md", "LICENSE"])
    copyFileSync(join(ROOT, "../..", name), join(ROOT, name));

  console.log(`build-dist: building native libraries at ${TRAMPOLINE_DIR}`);

  // Clean + rebuild to guarantee the dylibs are fresh (both arch slices).
  const make = await $`make -C ${TRAMPOLINE_DIR} clean all BUN=${process.execPath}`.nothrow();
  if (make.exitCode !== 0) {
    die(`make failed with exit ${make.exitCode}`);
  }

  const modules = (await Bun.file(clientModules())
    .json()) as string[];
  for (const path of [
    ...NATIVE_LIBRARIES.map(nativeLibrary),
    ...modules.map((m) => clientLibrary(m)),
  ]) {
    const name = relative(TRAMPOLINE_DIR, path);
    if (!existsSync(path)) die(`expected ${path} but it was not produced`);

    // Both arch slices must be there.
    const lipo = await $`lipo -info ${path}`
      .nothrow()
      .quiet();
    if (lipo.exitCode !== 0) die(`lipo -info failed: ${lipo.stderr.toString()}`);
    const info = lipo.stdout
      .toString()
      .trim();
    if (!info.includes("arm64") || !info.includes("x86_64")) {
      die(`${name} is not universal (expected arm64 + x86_64): ${info}`);
    }
    console.log(`build-dist: ${name} is ${statSync(path).size} bytes, ready for pack`);
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  die(msg);
});
