// Functional verification that the auto-discovered codegen produces
// runtime-callable wrappers — exercises two construction shapes:
//
//   1. PLAIN_INIT: classes whose `+alloc` + `-init` produces a usable
//      instance (most NS* utility classes — formatters, locks, queues).
//   2. CLASS_CLUSTER: classes whose `-init` returns nil per Cocoa
//      semantics (NSString, NSNumber, NSArray, NSDictionary, NSSet —
//      these are abstract façades over private placeholder subclasses).
//      Real construction goes through a `+factoryWith…:` class method.
//
// We do NOT iterate every emitted class because many ObjC `+init`
// methods throw NSException (e.g. `[SKPurchaseIntent init]` ->
// "Use of unimplemented initializer"), and those exceptions escape JS
// try/catch via `objc_exception_throw` -> abort, killing the test
// process. Catching them would require an NSException handler invoked
// from C++ unwind, which bun:ffi cannot install. The "every class
// instantiates" property is therefore not testable in-process; the
// typecheck + import smoke test covers structural correctness, and
// this file covers behavioral correctness on representative shapes
// from BOTH categories so neither construction path is silently
// untested.

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const GENERATED_OBJC = join(REPO_ROOT, "packages/tswift/generated/objc");

/**
 * Which framework directory a class was emitted under.
 *
 * Attribution comes from `class_getImageName` at codegen time and is not what
 * end-users intuit — NSArray, NSDictionary, NSDate and NSSet are all emitted
 * under CoreFoundation, not Foundation — and it can move between SDKs. This
 * file used to carry that mapping as a hand-written literal per class, so an
 * SDK that reattributed a class failed the test for a reason with nothing to
 * do with the behaviour under test: NSSet moved to CoreFoundation on SDK 26.5
 * and the hardcoded "Foundation" path stopped resolving.
 *
 * Derive it instead. The curated lists below then name only the class and its
 * construction shape, which is what they are actually asserting.
 */
function frameworkOf(className: string): string {
  const hits = readdirSync(GENERATED_OBJC, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .filter((e) => existsSync(join(GENERATED_OBJC, e.name, `${className}.ts`)))
    .map((e) => e.name);

  if (hits.length === 0) {
    throw new Error(
      `${className} was not emitted under any framework in generated/objc. ` +
        "Run `bun run codegen` first.",
    );
  }
  if (hits.length > 1) {
    // Genuinely ambiguous — the caller has to say which one it means, and
    // picking silently would hide a codegen problem.
    throw new Error(`${className} is emitted under several frameworks: ${hits.join(", ")}`);
  }
  return hits[0]!;
}

// These lists name classes only. The framework each one was emitted under is
// resolved by `frameworkOf` above, because that attribution comes from
// `objc_copyClassNamesForImage` / `class_getImageName` and is neither
// intuitive nor stable across SDKs — NSObject lives in libobjc (not
// Foundation, and is not generated at all), while NSArray, NSDictionary,
// NSDate, NSMutableArray and NSSet are all under CoreFoundation.

const PLAIN_INIT_CLASSES: readonly string[] = [
  "NSDate",
  "NSDateFormatter",
  "NSNumberFormatter",
  "NSCountedSet",
  "NSOperationQueue",
  "NSCondition",
  "NSLock",
  "NSRecursiveLock",
  "CLLocationManager",
  "MKPointAnnotation",
];

// Class-cluster construction shape — these classes' wrappers MUST
// expose the class-method factory; -init alone returns nil.
interface ClusterCase {
  className: string;
  factory: string;
  argLiteral: string;
}
const CLASS_CLUSTER_CASES: ClusterCase[] = [
  {
    className: "NSString",
    factory: "stringWithUTF8String_",
    argLiteral: 'Buffer.from("hello\\0")',
  },
  { className: "NSNumber", factory: "numberWithInt_", argLiteral: "42" },
  { className: "NSArray", factory: "array", argLiteral: "" },
  { className: "NSDictionary", factory: "dictionary", argLiteral: "" },
  { className: "NSSet", factory: "set", argLiteral: "" },
];

// Each in a process of its own, so that one crash does not hide the others.
async function runScript(
  repoRoot: string,
  script: string,
): Promise<{ exit: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn({
    cmd: [process.execPath, "-e", script],
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const exit = await proc.exited;
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exit, stdout, stderr };
}

describe("ObjC auto-discovered wrappers — plain alloc()+init() round-trip", () => {
  test("manifest contains at least 10 plain-init curated classes", () => {
    expect(PLAIN_INIT_CLASSES.length).toBeGreaterThanOrEqual(10);
  });

  for (const className of PLAIN_INIT_CLASSES) {
    test(`${className}.alloc() returns non-null instance in fresh subprocess`, async () => {
      const framework = frameworkOf(className);
      const repoRoot = REPO_ROOT;
      const script = `
        const mod = await import("./packages/tswift/generated/objc/${framework}/${className}.ts");
        const Cls = mod["${className}"];
        if (!Cls || typeof Cls.alloc !== "function") { console.error("MISSING_ALLOC"); process.exit(2); }
        const inst = Cls.alloc();
        if (!inst || inst._ptr === 0n) { console.error("NULL_ALLOC"); process.exit(3); }
        console.log("OK", inst._ptr);
      `;
      const { exit, stdout, stderr } = await runScript(repoRoot, script);
      if (exit !== 0) throw new Error(`exit=${exit}\nstdout=${stdout}\nstderr=${stderr}`);
      expect(stdout).toMatch(/^OK \d+/);
    });
  }
});

describe("ObjC auto-discovered wrappers — class-cluster factory round-trip", () => {
  test("manifest contains at least 5 class-cluster cases", () => {
    expect(CLASS_CLUSTER_CASES.length).toBeGreaterThanOrEqual(5);
  });

  for (const { className, factory, argLiteral } of CLASS_CLUSTER_CASES) {
    test(`${className}.${factory}(...) returns non-null instance in fresh subprocess`, async () => {
      const framework = frameworkOf(className);
      const repoRoot = REPO_ROOT;
      const script = `
        const mod = await import("./packages/tswift/generated/objc/${framework}/${className}.ts");
        const Cls = mod["${className}"];
        if (!Cls || typeof Cls.${factory} !== "function") {
          console.error("MISSING_FACTORY:" + Object.keys(Cls).filter(k => typeof Cls[k] === "function").join(","));
          process.exit(2);
        }
        const inst = Cls.${factory}(${argLiteral});
        if (!inst || inst._ptr === 0n) { console.error("NULL_FACTORY"); process.exit(3); }
        console.log("OK", inst._ptr);
      `;
      const { exit, stdout, stderr } = await runScript(repoRoot, script);
      if (exit !== 0) throw new Error(`exit=${exit}\nstdout=${stdout}\nstderr=${stderr}`);
      expect(stdout).toMatch(/^OK \d+/);
    });
  }
});
