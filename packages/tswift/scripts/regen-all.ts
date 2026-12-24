#!/usr/bin/env bun
/**
 * Make everything under `generated/`, which is not committed: the declarations
 * of Apple's Objective-C classes, then the catalog of Swift functions with its
 * TypeScript declarations, whose generator uses the first.
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

export const STEPS: readonly (readonly string[])[] = [
  ["src/objc/fw-codegen-cli.ts", "--all"],
  ["scripts/gen-function-catalog.ts"],
];

/** Remove what was generated, but not `_imported`: the compiler takes 40 seconds
 *  to say it, and it is used only for the SDK and compiler it is from. */
export function clear(generated: string): void {
  if (!existsSync(generated)) return;
  for (const name of readdirSync(generated))
    if (name !== "_imported") rmSync(join(generated, name), { recursive: true });
}

if (import.meta.main) {
  clear(join(ROOT, "generated"));
  for (const step of STEPS) {
    const { exitCode } = Bun.spawnSync([process.execPath, "run", ...step], {
      cwd: ROOT,
      stdio: ["inherit", "inherit", "inherit"],
    });
    if (exitCode !== 0) {
      console.error(`regen-all: ${step[0]} failed`);
      process.exit(exitCode);
    }
  }
}
