/**
 * CoreLocation integration test — exercises the auto-generated
 * CLLocationManager wrapper + makeCLLocationManagerDelegate factory
 * directly. Confirms:
 *   1. CLLocationManager.alloc() returns a non-null instance
 *   2. setDesiredAccuracy / requestWhenInUseAuthorization /
 *      requestLocation / stopUpdatingLocation dispatch without throwing
 *   3. The auto-synthesized delegate class is registered with the ObjC
 *      runtime (proves the protocol-synthesis emitter wired class_addMethod)
 *   4. Multiple alloc() calls return distinct manager pointers
 *
 * `alloc()` is NOT auto-chained with `-init` — see the comment on
 * `callMethod` in `packages/tswift/src/objc/runtime.ts` for why (auto-chaining
 * would call `-init` on an object the caller meant to initialize with a
 * custom designated initializer). This file used to call methods on the
 * UNINITIALIZED alloc result; CoreLocation tolerates the calls but then
 * traps inside `-dealloc`, so the process died with SIGTRAP whenever the
 * manager was released — which, finalizers being deferred, was usually in
 * some later test file. `alloc().init()` is the fix and the documented
 * usage.
 *
 * This does not exercise the location-delivery path, which requires real GPS.
 */

import type { CLLocation } from "tswift/objc/CoreLocation/CLLocation";
import type { NSArray } from "tswift/objc/Foundation/NSArray";
import { describe, test, expect } from "bun:test";
import type { Pointer } from "bun:ffi";

describe("CoreLocation auto-gen wrappers", () => {
  test("CLLocationManager.alloc() returns a non-null manager", async () => {
    const { CLLocationManager } = await import("tswift/objc/CoreLocation/CLLocationManager");
    const mgr = CLLocationManager.alloc()
      .init();
    expect(mgr._ptr).not.toBe(0n);
  });

  test("desiredAccuracy + control methods dispatch without throwing", async () => {
    const { CLLocationManager } = await import("tswift/objc/CoreLocation/CLLocationManager");
    const mgr = CLLocationManager.alloc()
      .init();
    mgr.desiredAccuracy = 1000;
    expect(mgr.desiredAccuracy).toBe(1000);
    expect(() => mgr.requestWhenInUseAuthorization()).not.toThrow();
    expect(() => mgr.stopUpdatingLocation()).not.toThrow();
  });

  test("delegate factory + delegate property wires without crashing", async () => {
    const { CLLocationManager } = await import("tswift/objc/CoreLocation/CLLocationManager");
    const { makeCLLocationManagerDelegate } =
      await import("tswift/objc/CoreLocation/protocols/CLLocationManagerDelegate");
    const mgr = CLLocationManager.alloc()
      .init();
    const updates: NSArray<CLLocation>[] = [];
    const delegate = makeCLLocationManagerDelegate({
      locationManager_didUpdateLocations: (_mgr, locArr) => {
        updates.push(locArr);
      },
    });
    expect(delegate._ptr).not.toBe(0n);
    mgr.delegate = delegate;
    expect(mgr.delegate?._ptr).toBe(delegate._ptr);
    // No location events fire synchronously without GPS — array stays empty.
    expect(updates.length).toBe(0);
  });

  test("multiple alloc() calls return distinct manager pointers", async () => {
    const { CLLocationManager } = await import("tswift/objc/CoreLocation/CLLocationManager");
    const a = CLLocationManager.alloc()
      .init();
    const b = CLLocationManager.alloc()
      .init();
    expect(a._ptr).not.toBe(b._ptr);
  });

  test("auto-synthesized CLLocationManagerDelegate class is registered with the ObjC runtime", async () => {
    const { makeCLLocationManagerDelegate } =
      await import("tswift/objc/CoreLocation/protocols/CLLocationManagerDelegate");
    // Force the synthesizer to run.
    makeCLLocationManagerDelegate({});

    const { dlopen, FFIType, ptr, toArrayBuffer } = await import("bun:ffi");
    const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
      objc_getClassList: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
      class_getName: { args: [FFIType.u64], returns: FFIType.u64 },
    });
    // bun:ffi accepts null for Pointer args (= NULL); the TS type doesn't admit null.
    const total = libobjc.symbols.objc_getClassList(null as unknown as Pointer, 0) as number;
    const buf = new BigUint64Array(total);
    libobjc.symbols.objc_getClassList(ptr(buf) as Pointer, total);
    let found = false;
    for (let i = 0; i < total; i++) {
      const cls = buf[i];
      if (cls === 0n) continue;
      const namePtr = libobjc.symbols.class_getName(cls) as bigint;
      if (namePtr === 0n) continue;
      const ab = toArrayBuffer(Number(namePtr) as Pointer, 0, 256);
      const nb = new Uint8Array(ab);
      const end = nb.indexOf(0);
      const name = new TextDecoder().decode(nb.subarray(0, end === -1 ? 256 : end));
      if (name.startsWith("TSwift_CLLocationManagerDelegate_")) {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
  });
});
