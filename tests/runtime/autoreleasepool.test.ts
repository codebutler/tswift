/**
 * `autoreleasepool` — draining what Objective-C autoreleases.
 *
 * Nothing in tswift ever pushed or popped an autorelease pool. AppKit
 * creates one per event only inside `-[NSApplication run]`, and tswift
 * pumps events itself (`runLoop`, `runMainLoopUntilIdle`), so every object
 * autoreleased during an FFI call on the main thread stayed alive for the
 * life of the process.
 *
 * Found through SwiftUI: releasing an `NSHostingView` that hosts a
 * `SubscriptionView` did not cancel the subscription, because SwiftUI's
 * autoreleased references kept the view alive. The same sequence written in
 * Swift inside `autoreleasepool { }` deallocates the view and stops delivery.
 *
 * Observed through a WEAK reference, which the runtime clears at deallocation.
 */
import { describe, expect, test } from "bun:test";
import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { objc, autoreleasepool } from "tswift/objc";

const isMac = process.platform === "darwin";

describe.if(isMac)("autoreleasepool", () => {
  const lib = dlopen("/usr/lib/libobjc.A.dylib", {
    objc_initWeak: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.u64 },
    objc_loadWeakRetained: { args: [FFIType.ptr], returns: FFIType.u64 },
    objc_destroyWeak: { args: [FFIType.ptr], returns: FFIType.void },
  }).symbols;

  /** Allocate an object whose only strong reference is an autorelease. */
  const autoreleasedObject = (): bigint => {
    const o = objc.msg0(objc.msg0(objc.cls("NSObject"), "alloc"), "init");
    return objc.msg0(o, "autorelease");
  };

  const isAlive = (slot: BigUint64Array): boolean => {
    const strong = lib.objc_loadWeakRetained(ptr(slot) as Pointer) as bigint;
    if (strong === 0n) return false;
    objc.msg0(strong, "release");
    return true;
  };

  test("an object autoreleased inside the pool is deallocated when it drains", () => {
    const slot = new BigUint64Array(1);
    autoreleasepool(() => {
      lib.objc_initWeak(ptr(slot) as Pointer, autoreleasedObject());
      expect(isAlive(slot)).toBe(true);
    });
    expect(isAlive(slot)).toBe(false);
    lib.objc_destroyWeak(ptr(slot) as Pointer);
  });

  test("the pool drains even when the body throws, and the error propagates", () => {
    const slot = new BigUint64Array(1);
    expect(() =>
      autoreleasepool(() => {
        lib.objc_initWeak(ptr(slot) as Pointer, autoreleasedObject());
        throw new Error("inside");
      }),
    ).toThrow("inside");
    expect(isAlive(slot)).toBe(false);
    lib.objc_destroyWeak(ptr(slot) as Pointer);
  });

  test("the body's return value comes back", () => {
    expect(autoreleasepool(() => 42)).toBe(42);
  });
});
