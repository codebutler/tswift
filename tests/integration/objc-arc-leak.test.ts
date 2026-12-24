// Verifies ARC-style ownership doesn't leak when wrappers cycle through
// construct → drop. If the ARC retain on autoreleased returns
// (by Cocoa's naming rule)
// were missing or doubled, heap growth
// would scale linearly with the cycle count.
//
// Target: NSURL.URLWithString: returns an autoreleased NSURL by Cocoa
// convention (selector doesn't begin with alloc/new/copy/mutableCopy).
// The wrapper must `objc_retain` so the JS-side SwiftValue actually owns
// a strong reference; the FinalizationRegistry then `objc_release`s on
// GC.
//
// Threshold: < 8 MB growth across 5000 cycles. The leaking shape (no
// release in finalizer, or double-retain) measured ~120-200 KB / 100
// cycles in pre-fix experiments; the fix landed alongside the
// auto-discovery pipeline.

import { describe, expect, test } from "bun:test";
import { objc } from "tswift/objc";

describe("ObjC ARC ownership — autoreleased return + GC cycle stability", () => {
  test("5000 NSURL.URLWithString cycles keep heap growth under 8 MB", () => {
    objc.import("Foundation");
    // Warm up the codegen + JIT before measuring.
    // objc.NSURL is dynamic-class via Proxy; not declared on ObjCRuntime.
    const NSURL = objc.NSURL as unknown as { URLWithString_(s: bigint): unknown };
    for (let i = 0; i < 100; i++) {
      const s = objc.nsString(`https://example.com/${i}`);
      void NSURL.URLWithString_(s);
    }
    Bun.gc(true);

    const before = process.memoryUsage().heapUsed;

    for (let i = 0; i < 5000; i++) {
      const s = objc.nsString(`https://example.com/${i}`);
      const url = NSURL.URLWithString_(s);
      void url;
      if ((i & 0xff) === 0xff) Bun.gc(false);
    }
    Bun.gc(true);
    Bun.gc(true);

    const after = process.memoryUsage().heapUsed;
    const growthMB = (after - before) / (1024 * 1024);
    if (growthMB > 8) {
      throw new Error(`heap grew ${growthMB.toFixed(2)} MB across 5000 cycles — likely ARC leak`);
    }
    expect(growthMB).toBeLessThan(8);
  });
});
