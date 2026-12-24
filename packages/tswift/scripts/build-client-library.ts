#!/usr/bin/env bun
/**
 * Build what Apple ships only as source: `trampoline/client/<Module>.dylib`,
 * with a function for each one that is compiled into its callers and for each
 * default argument, and `<Module>.json`, which says which is which.
 *
 *   bun run scripts/build-client-library.ts [Module…]
 *
 * All of them, `make` does. `modules.json` is written when all are done.
 *
 * The Swift is written by `codegen/client-library.ts` from Apple's interfaces
 * and only calls Apple's functions. The package ships the result.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { API_FRAMEWORKS } from "../src/codegen/api-frameworks";
import { buildClientLibraries } from "../src/codegen/client-library-compile";
import { clientLibrary, clientModules } from "../src/native-library";

const TRAMPOLINE = join(import.meta.dir, "../src/trampoline");
const out = join(TRAMPOLINE, "client");

const asked = process.argv.slice(2);
if (asked.length === 0) rmSync(out, { recursive: true, force: true });
await buildClientLibraries(
  asked.length > 0 ? asked : API_FRAMEWORKS,
  {
    out,
    targets: ["arm64-apple-macos14.0", "x86_64-apple-macos14.0"],
    moduleCache: join(TRAMPOLINE, ".modulecache"),
  },
  (said) => {
    console.log(said);
  },
);
if (asked.length === 0)
  await Bun.write(
    clientModules(),
    `${JSON.stringify(API_FRAMEWORKS.filter((m) => existsSync(clientLibrary(m))))}\n`,
  );
