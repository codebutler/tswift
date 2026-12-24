#!/usr/bin/env bun
/**
 * After `bun install`, here or of the package elsewhere: make what is not in git.
 *
 * 1. The native libraries in `src/trampoline/`. The published package
 *    has them already.
 * 2. `generated/`, from the SDK of this machine. The published package does not.
 *
 * A failure is a warning, so that the install goes on: what is missing says so
 * when it is imported.
 */

import { existsSync } from "fs";
import { join } from "path";
import { spawnSync } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;
const TRAMPOLINE_DIR = join(ROOT, "src/trampoline");
export const BUILT = ["libtrampoline.dylib", "libswiftui_adapters.dylib", "client/modules.json"];
const GENERATED_DIR = join(ROOT, "generated");
// Written by the last step of the codegen only. If this is missing, the
// generated/ tree is either absent or partial, and we need to re-run.
export const GENERATED_SENTINEL = join(GENERATED_DIR, "api/SwiftUI.ts");

function log(msg: string): void {
  console.log(`[tswift postinstall] ${msg}`);
}

function warn(msg: string): void {
  console.warn(`[tswift postinstall] ${msg}`);
}

function missingDylibs(): string[] {
  return BUILT.filter((name) => !existsSync(join(TRAMPOLINE_DIR, name)));
}

function buildTrampoline(): void {
  const missing = missingDylibs();
  if (missing.length === 0) {
    log(`native libraries already present, skipping rebuild`);
    return;
  }

  log(`${missing.join(", ")} missing — attempting to build from source`);

  const result = spawnSync("make", ["-C", TRAMPOLINE_DIR, `BUN=${process.execPath}`], {
    stdio: "inherit",
    encoding: "utf8",
  });

  if (result.error) {
    warn(
      `make is not available (${result.error.message}), so the native ` +
        `libraries are missing; tswift will throw at first import. ` +
        `Install Xcode Command Line Tools (xcode-select --install) and ` +
        `run \`make -C ${TRAMPOLINE_DIR}\`.`,
    );
    return;
  }

  if (result.status !== 0) {
    warn(
      `make exited with status ${result.status}. See the output above. ` +
        `You can retry manually with \`make -C ${TRAMPOLINE_DIR}\`.`,
    );
    return;
  }

  const stillMissing = missingDylibs();
  if (stillMissing.length === 0) {
    log(`built the native libraries successfully`);
  } else {
    warn(`make finished but ${stillMissing.join(", ")} still missing in ${TRAMPOLINE_DIR}`);
  }
}

function runCodegen(): void {
  if (existsSync(GENERATED_SENTINEL)) {
    log(`generated/ already present, skipping regen`);
    return;
  }

  log(`generated/ missing — running codegen pipeline`);

  const result = spawnSync(process.execPath, ["run", join(ROOT, "scripts/regen-all.ts")], {
    stdio: "inherit",
    encoding: "utf8",
  });

  if (result.error) {
    warn(
      `bun is not available on PATH (${result.error.message}). codegen ` +
        `did not run; tswift will throw at first import. Install Bun ` +
        `(https://bun.sh) and re-run ${"`bun run codegen`"}.`,
    );
    return;
  }

  if (result.status !== 0) {
    warn(
      `codegen exited with status ${result.status}. See the output above. ` +
        `You can retry manually with ${"`bun run codegen`"}. The ` +
        `typical cause is a missing .swiftinterface file in the Xcode SDK ` +
        `— check that /Applications/Xcode.app is installed and that ` +
        `${"`xcode-select -p`"} points at it.`,
    );
    return;
  }

  if (existsSync(GENERATED_SENTINEL)) {
    log(`codegen completed successfully`);
  } else {
    warn(`codegen finished but ${GENERATED_SENTINEL} is still missing`);
  }
}

function main(): void {
  if (process.platform !== "darwin") {
    return;
  }

  buildTrampoline();
  runCodegen();
}

if (import.meta.main) main();
