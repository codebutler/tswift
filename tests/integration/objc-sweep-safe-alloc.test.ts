// Validates the auto-discovered ObjC codegen at scale by attempting
// `+[Cls alloc]` on a sample of every framework's classes, in-process,
// using objcMsgSafe to catch NSException without aborting.
//
// Without objcMsgSafe this test would be impossible — even one
// abstract-class alloc that raises would kill the whole bun process
// (the existing objc-sweep-instantiate.test.ts works around this by
// spawning a fresh subprocess per class, ~150ms each = minutes for
// 28k classes). With safe dispatch, we can probe hundreds of classes
// in a single process in seconds and bucket the outcomes.
//
// The test sample: one class per framework dir under generated/objc/.
// That's ~230 classes — covers the framework-load path for every
// shipped framework, exercises the auto-discovery output's ABI
// integrity, and surfaces any regressions where our codegen produces
// a +alloc that no longer matches Apple's runtime.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { objc } from "tswift/objc";
import { objcMsgSafe } from "tswift/internal/objc/runtime";

interface SampleEntry {
  framework: string;
  className: string; // original ObjC name (for objc_getClass)
  tsName: string; // sanitized TS-identifier name (for the file)
}

// The wrapper file contains `objc_getClass(_cstr("RealName"))` calls;
// extract the first one to recover the original ObjC class name even
// when the codegen sanitized it (e.g. `Foo.Bar` -> `Foo_Bar.ts`).
function originalClassName(wrapperFile: string): string | null {
  const src = readFileSync(wrapperFile, "utf8");
  const m = src.match(/objc_getClass\(_cstr\("([^"]+)"\)\)/);
  return m === null ? null : (m[1] ?? null);
}

function sampleOneClassPerFramework(root: string): SampleEntry[] {
  const out: SampleEntry[] = [];
  for (const fwName of readdirSync(root)) {
    const fwDir = join(root, fwName);
    if (!statSync(fwDir).isDirectory()) continue;
    for (const entry of readdirSync(fwDir)) {
      if (!entry.endsWith(".ts")) continue;
      const full = join(fwDir, entry);
      if (statSync(full).isDirectory()) continue;
      const tsName = entry.replace(/\.ts$/, "");
      const real = originalClassName(full) ?? tsName;
      out.push({ framework: fwName, className: real, tsName });
      break; // one per framework
    }
  }
  return out;
}

describe("ObjC sweep — safe-alloc bucket of every framework's classes", () => {
  const objcRoot = join(import.meta.dir, "..", "..", "packages/tswift/generated/objc");
  const sample = sampleOneClassPerFramework(objcRoot);

  test("sample contains at least 100 classes (one per framework)", () => {
    expect(sample.length).toBeGreaterThan(100);
  });

  test("safe-alloc surfaces success / NSException / null counts", () => {
    // Force the lazy framework-load path to run before we start probing,
    // so any framework-load NSException is also surfaced through our
    // catch path rather than aborting.
    objc.import("Foundation");
    objc.import("AppKit");

    let allocOk = 0; // +alloc returned non-null
    let allocNull = 0; // +alloc returned 0n (legitimate ARC pattern)
    let nsException = 0; // NSException caught by safe path
    let classNotFound = 0; // objc_getClass returned nil even after dlopen
    let frameworkLoadFailed = 0; // framework dylib couldn't be dlopened
    const exceptionSamples: { name: string; err: string }[] = [];
    for (const { framework, className } of sample) {
      // Import the framework first so objc_getClass can find its
      // classes. Pseudo-frameworks like ObjCRuntime + nested
      // sub-framework wrappers (`_CompositorServices_SwiftUI`) won't
      // match `/System/Library/Frameworks/<name>.framework/<name>`;
      // skip cleanly in that case.
      try {
        objc.import(framework);
      } catch (e) {
        frameworkLoadFailed++;
        if (exceptionSamples.length < 5) {
          const msg = e instanceof Error ? e.message : String(e);
          exceptionSamples.push({ name: `framework-load:${framework}`, err: msg });
        }
        continue;
      }
      try {
        const cls = (() => {
          try {
            return objc.cls(className);
          } catch {
            return 0n;
          }
        })();
        if (cls === 0n) {
          classNotFound++;
          continue;
        }
        const inst = objcMsgSafe(cls, "alloc");
        if (inst === 0n) allocNull++;
        else allocOk++;
      } catch (e) {
        nsException++;
        if (exceptionSamples.length < 5) {
          const msg = e instanceof Error ? e.message : String(e);
          exceptionSamples.push({ name: `${framework}/${className}`, err: msg });
        }
      }
    }

    // The point of the test is that the process DIDN'T CRASH while
    // safely-allocating ~200 classes from across the whole framework
    // surface. So we just assert positive counts and log the breakdown.
    const total = allocOk + allocNull + nsException + classNotFound + frameworkLoadFailed;
    // Allow for one or two missing entries — sample classes can be
    // _constants.ts edge cases that don't fit any bucket
    // cleanly; what matters is that the process didn't crash.
    expect(total).toBeGreaterThanOrEqual(sample.length - 2);
    // At least most classes should alloc cleanly. Exact ratios vary by
    // SDK version; the floor is intentionally loose.
    expect(allocOk).toBeGreaterThan(50);

    // Log the bucket counts so a regression in the auto-discovery
    // surface is visible in CI output.
    process.stderr.write(
      `\n[safe-alloc sweep] ${sample.length} classes:` +
        `  ok=${allocOk}` +
        `  null=${allocNull}` +
        `  nsException=${nsException}` +
        `  notFound=${classNotFound}` +
        `  frameworkLoadFailed=${frameworkLoadFailed}\n` +
        (exceptionSamples.length > 0
          ? `  Sample exceptions:\n` +
            exceptionSamples
              .map((s) => `    ${s.name}: ${s.err}`)
              .join("\n") +
            "\n"
          : ""),
    );
  }, 60_000);
});
