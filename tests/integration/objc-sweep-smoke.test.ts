// Smoke test: dynamic-import a representative sample of every emitted ObjC
// wrapper file under generated/objc/. Catches structural problems that
// typecheck misses (top-level dlopen failures, side-effecting top-level
// statements that throw, etc.).
//
// Sample strategy:
//   - One arbitrary class file per framework  (covers the framework's
//     dlopen + the class wrapper boilerplate)
//   - Every protocol file under generated/objc/<Fw>/protocols/ (synthesized
//     IMPs are the path with the most novel codegen + the most likely to
//     hit edge cases — full coverage)
//
// We deliberately do NOT import all 32k class files: each `await import()`
// cold-loads through Bun's resolver and runs the wrapper's top-level
// dlopen + cstr() calls; serial cost is ~10 minutes, parallelism does not
// help past Bun's import lock. The sample gives per-framework load coverage
// AND full protocol coverage in <60s.
//
// Instantiation coverage lives in objc-sweep-instantiate.test.ts.

import { describe, expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function sampleWrapperFiles(root: string): string[] {
  const out: string[] = [];
  for (const fwName of readdirSync(root)) {
    const fwDir = join(root, fwName);
    if (!statSync(fwDir).isDirectory()) continue;
    let pickedClass = false;
    for (const entry of readdirSync(fwDir)) {
      const full = join(fwDir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === "protocols") {
          for (const protoFile of readdirSync(full)) {
            if (protoFile.endsWith(".ts")) out.push(join(full, protoFile));
          }
        }
        continue;
      }
      if (entry.endsWith(".ts") && !pickedClass) {
        out.push(full);
        pickedClass = true;
      }
    }
  }
  return out;
}

describe("ObjC sweep — sampled imports + full protocol coverage", () => {
  const repoRoot = join(import.meta.dir, "..", "..");
  const objcRoot = join(repoRoot, "packages/tswift/generated/objc");
  const sample = sampleWrapperFiles(objcRoot);

  test("sample contains 1 class per framework + every protocol file", () => {
    // 229 classes and 3,629 protocols with the pinned SDK.
    expect(sample.length).toBeGreaterThan(3000);
  });

  test("every sampled wrapper imports without throwing", async () => {
    const failures: { file: string; err: string }[] = [];
    const BATCH = 32;
    async function importOne(file: string): Promise<void> {
      try {
        await import(file);
      } catch (e) {
        const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        failures.push({ file: relative(repoRoot, file), err: msg });
      }
    }
    for (let i = 0; i < sample.length; i += BATCH) {
      await Promise.all(
        sample
          .slice(i, i + BATCH)
          .map(importOne),
      );
    }
    if (failures.length > 0) {
      const head = failures
        .slice(0, 20)
        .map((f) => `  ${f.file}: ${f.err}`)
        .join("\n");
      throw new Error(`${failures.length}/${sample.length} wrappers failed import:\n${head}`);
    }
    expect(failures.length).toBe(0);
  }, 300_000);
});
