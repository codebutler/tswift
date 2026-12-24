/**
 * Regression test: `+[Class alloc]` followed by no init must NOT
 * crash when the JS proxy is GC'd.
 *
 * The previous behavior released the +1 retain via the
 * FinalizationRegistry, which routed through `-[Class dealloc]` on an
 * uninitialized instance. For classes whose dealloc dereferences ivars
 * normally set by the designated initializer (MKMapView reads
 * `[self+0x238]`, an internal observer/delegate slot), that crashed
 * with `EXC_BAD_ACCESS at address 0x238`.
 *
 * Fix: `wrapInstance` tracks alloc results in `uninitializedPtrs`;
 * the FR callback skips release for any pointer still in that set.
 * The +1 retain leaks until process exit — bounded cost since these
 * are test-only "alloc but never init" patterns.
 *
 * Crash signature pre-fix:
 *   panic(main thread): Segmentation fault at address 0x238
 *   frame #0: MapKit`-[MKMapView dealloc] + 348
 */
import { describe, test, expect } from "bun:test";

const isMac = process.platform === "darwin";

describe.skipIf(!isMac)("ObjC alloc-without-init dealloc safety", () => {
  test("MKMapView.alloc() proxy can be released via FR without crashing", async () => {
    const { MKMapView } = await import("tswift/objc/MapKit/MKMapView");
    // Allocate an MKMapView and immediately drop the only reference.
    // FR will fire eventually; with the fix, release is skipped.
    {
      const v = MKMapView.alloc();
      expect(v._ptr).not.toBe(0n);
    }
    // Force GC to nudge the FinalizationRegistry. If the fix
    // regressed, the next `bun.gc(true)` (or process teardown) would
    // crash. We can't deterministically synchronize FR timing in JSC,
    // but the test-completion path verifies no crash.
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") {
      Bun.gc(true);
    }
    // If we got here, the FR callback didn't crash.
    expect(true).toBe(true);
  });

  test("100 MKMapView allocs without init don't crash on cleanup", async () => {
    const { MKMapView } = await import("tswift/objc/MapKit/MKMapView");
    for (let i = 0; i < 100; i++) {
      const v = MKMapView.alloc();
      expect(v._ptr).not.toBe(0n);
    }
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") {
      Bun.gc(true);
    }
    expect(true).toBe(true);
  });
});
