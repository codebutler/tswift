/**
 * ObjC wrapper ownership is a property of each WRAPPER, not of an address.
 *
 * `+alloc` returns an instance that `-init…` consumes. The finalizer must not
 * release an alloc wrapper whose instance was handed to init, and must not
 * release one that was never initialized. That state used to live in two sets
 * keyed by POINTER, which cannot describe two wrappers of one address.
 * `-[NSBundle initWithPath:]` for a path it has already loaded frees the
 * freshly allocated instance and returns the cached bundle — so the next
 * `+alloc` can reuse the freed address, the set holds that address once for
 * two alloc wrappers, and one of them releases memory that no longer holds an
 * object. Under GC that crashed whichever test happened to be running.
 *
 * Runs in a child process: the failure mode is a crash, and a crash in the
 * test process would take the whole suite down with it.
 */
import { describe, expect, test } from "bun:test";
import { objc } from "tswift/objc";
import { existsSync } from "node:fs";

const BUNDLE = new URL("../assets/TSwiftAssets.bundle", import.meta.url).pathname;
const REPO_ROOT = new URL("../..", import.meta.url).pathname;
const have = process.platform === "darwin" && existsSync(BUNDLE);

describe.if(have)("ObjC wrapper ownership", () => {
  test("repeated alloc/init of a cached bundle releases each wrapper's own reference, once", async () => {
    const script = `
      const { dlopen, FFIType } = await import("bun:ffi");
      const { objc } = await import("./packages/tswift/src/objc/index.ts");
      const { autoreleasepool } = await import("./packages/tswift/src/objc/autorelease-pool.ts");
      const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
        CFGetRetainCount: { args: [FFIType.u64], returns: FFIType.i64 },
      });
      objc.import("AppKit");
      // Pools drained around every step: NSBundle autoreleases internally,
      // and an undrained pool would hold references the count then shows.
      const first = autoreleasepool(() => objc.NSBundle.alloc().initWithPath_(${JSON.stringify(BUNDLE)}));
      // Pinned: a trailing reference does not keep a module-scope binding alive
      // through GC, and a collected \`first\` would release its own +1.
      globalThis.__first = first;
      const ptr = first._ptr;
      const baseline = Number(cf.symbols.CFGetRetainCount(ptr));
      autoreleasepool(() => {
        const held = [];
        for (let i = 0; i < 50; i++) held.push(autoreleasepool(() => objc.NSBundle.alloc().initWithPath_(${JSON.stringify(BUNDLE)})));
        if (held.some((b) => b._ptr !== ptr)) { console.log("NOT-CACHED"); process.exit(0); }
      });
      for (let i = 0; i < 10; i++) { Bun.gc(true); await Bun.sleep(10); }
      console.log(JSON.stringify({ baseline, after: Number(cf.symbols.CFGetRetainCount(ptr)) }));
      process.exit(0);
    `;
    const proc = Bun.spawn({
      cmd: [process.execPath, "-e", script],
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exit, stderr).toBe(0);
    const line = stdout
      .trim()
      .split("\n")
      .pop()!;
    expect(line).not.toBe("NOT-CACHED");
    const { baseline, after } = JSON.parse(line) as { baseline: number; after: number };
    // Fifty wrappers took fifty references and gave back fifty.
    expect(after).toBe(baseline);
  });

  test("a promise can hold an object", async () => {
    const date = objc.NSDate.date();
    expect(await Promise.resolve(date)).toBe(date);
    const { NSDate } = objc;
    expect(await Promise.resolve(NSDate)).toBe(NSDate);
  });
});
