#!/usr/bin/env bun
/**
 * Emit `generated/api/_functions.ts`, the function catalog of Apple's
 * modules, and `generated/api/`, its TypeScript declarations.
 *
 *   bun run scripts/gen-function-catalog.ts [--check]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { API_FRAMEWORKS } from "../src/codegen/api-frameworks";
import { buildCatalog, render, renderDeclarations, withoutInherited } from "../src/codegen/catalog";

const GENERATED = join(import.meta.dir, "../generated");

const emitted = withoutInherited(await buildCatalog(API_FRAMEWORKS));
const files = new Map([[join(GENERATED, "api/_functions.ts"), render(emitted)]]);
for (const [name, text] of renderDeclarations(emitted))
  files.set(join(GENERATED, "api", name), text);
for (const [path, text] of files) {
  if (!process.argv.includes("--check")) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  } else if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
    console.error(`${path} is out of date: bun run scripts/gen-function-catalog.ts`);
    process.exit(1);
  }
}
const count = Object.values(emitted.catalog.functions)
  .flatMap((f) =>
    Object.values(f)
      .flat(),
  ).length;
console.log(
  `${count} functions, ${Object.keys(emitted.catalog.descriptors).length} descriptors, ${emitted.skipped.length} skipped`,
);
