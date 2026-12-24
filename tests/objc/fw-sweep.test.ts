/** Making the wrappers of many frameworks: several at a time, with the SDK's
 *  headers read once for all of them. */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweep } from "tswift/internal/objc/fw-codegen-cli";

const root = mkdtempSync(join(tmpdir(), "fw-sweep-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const filesOf = (dir: string): Map<string, string> =>
  new Map(
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => [f, readFileSync(join(dir, f), "utf8")]),
  );

test("gives results in the order asked for, whichever finishes first", async () => {
  const results = await sweep(
    ["AppKit", "Accounts", "NoSuchFramework", "CoreLocation"],
    join(root, "many"),
  );
  expect(results.map((r) => r.framework)).toEqual([
    "AppKit",
    "Accounts",
    "NoSuchFramework",
    "CoreLocation",
  ]);
  expect(results.map((r) => r.status)).toEqual(["ok", "ok", "error", "ok"]);
  expect(results[2]!.error).toContain("NoSuchFramework");
  expect(results[0]!.classes).toBeGreaterThan(500);
}, 60_000);

test("writes what making one framework alone writes", async () => {
  await sweep(["CoreLocation"], join(root, "one"));
  const one = filesOf(join(root, "one"));
  expect(one.size).toBeGreaterThan(20);
  const run = Bun.spawnSync([
    process.execPath,
    "packages/tswift/src/objc/fw-codegen-cli.ts",
    "CoreLocation",
    "--out-root",
    join(root, "alone"),
  ]);
  expect(run.exitCode).toBe(0);
  expect(filesOf(join(root, "alone"))).toEqual(one);
  expect(one.get("CoreLocation/CLLocationManager.ts")).toContain("startUpdatingLocation");
}, 60_000);

test("writes the blocks that methods take, and wrappers of declared methods only", () => {
  const { blocks } = require(join(root, "one/_blocks.ts")) as { blocks: string };
  const read = JSON.parse(blocks) as Record<string, Record<string, Record<number, string>>>;
  expect(read["NSArray"]!["-sortedArrayUsingComparator:"]).toEqual({ 0: "q@?@@" });
  expect(read["CLGeocoder"]!["-geocodeAddressString:completionHandler:"]).toEqual({ 1: "v@?@@" });
  expect(filesOf(join(root, "many")).get("AppKit/NSWindow.ts")).not.toContain(
    "nsis_descriptionOfVariable",
  );
});

test("types what a method gives, and a property as one", () => {
  const files = filesOf(join(root, "many"));
  const window = files.get("AppKit/NSWindow.ts")!;
  expect(window).toMatch(/ contentView: NSView \| null;/);
  expect(window).toContain("get title(): NSString; set title(title: NSString | string);");
  expect(window).toMatch(/readonly screen: NSScreen \| null;/);
  expect(files.get("AppKit/NSView.ts")).toContain(
    "get subviews(): NSArray<NSView>; set subviews(subviews: NSArray);",
  );
});

test("types a block that a delegate is given as a function, and a delegate by all protocols that its own refines", async () => {
  await sweep(["Foundation"], join(root, "foundation"));
  const delegate = filesOf(join(root, "foundation")).get(
    "Foundation/protocols/NSURLSessionDataDelegate.ts",
  )!;
  const made = delegate.slice(delegate.indexOf("export interface NSURLSessionDataDelegateImpl"));
  expect(made).toContain("completionHandler: (a: bigint) => void): void;");
  expect(made).toContain(
    "completionHandler: (a: bigint, b: NSURLCredential | null) => void): void;",
  );
  expect(made).toContain(
    '"-URLSession:dataTask:didReceiveResponse:completionHandler:","v48@0:8@16@24@32@?<v@?q>40"',
  );
  expect(made).toContain(
    "  URLSession_task_didCompleteWithError?(uRLSession: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError | null): void;",
  );
  // It is an NSObject already.
  expect(made).not.toContain("isEqual");
}, 60_000);

test("adds what a category declares to the class of the other framework, once", () => {
  const files = filesOf(join(root, "many"));
  const runtime = files.get("AppKit/_runtime.ts")!;
  expect(runtime).toContain('declare module "../Foundation/NSString" {');
  // The class's own name is there already.
  expect(runtime).toContain('declare module "../Foundation/NSFileManager" {');
  expect(runtime).toContain('import type {  } from "../Foundation/NSFileManager"');
});

// In a program that wants no unused names, it refuses a type parameter that
// nothing uses, which `tsc` lets through.
test("passes the checks of `bun compile`", () => {
  const entry = join(root, "program.ts");
  const from = new URL("../../packages/tswift/generated/objc/", import.meta.url).pathname;
  const frameworks = ["Foundation", "AppKit", "MapKit", "GameplayKit"];
  writeFileSync(
    entry,
    [
      ...frameworks.map((f) => `import * as ${f} from "${from}${f}";`),
      `console.log([${frameworks.join(", ")}]);`,
    ].join("\n"),
  );
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ extends: new URL("../../tsconfig.json", import.meta.url).pathname }),
  );
  const run = Bun.spawnSync([
    process.execPath,
    "compile",
    entry,
    "--outfile",
    join(root, "program"),
  ]);
  expect(run.exitCode, run.stderr.toString() + run.stdout.toString()).toBe(0);
}, 60_000);
