import { describe, test, expect, beforeAll } from "bun:test";
import type { objc as objcType } from "tswift/objc";

const isMac = process.platform === "darwin";

describe.if(isMac)("ObjC runtime via Proxy", () => {
  let objc: typeof objcType;

  beforeAll(async () => {
    const mod = await import("tswift/objc");
    objc = mod.objc;
  });

  test("import AppKit framework", () => {
    objc.import("AppKit");
    expect(true).toBe(true); // didn't crash
  });

  test("get NSApplication class and call sharedApplication", () => {
    objc.import("AppKit");
    const app = objc.NSApplication.sharedApplication;
    expect(app).toBeDefined();
    expect(app._ptr).not.toBe(0n);
  });

  test("create NSString via stringWithUTF8String", () => {
    objc.import("Foundation");
    const str = objc.NSString.stringWithUTF8String_("hello");
    expect(str).toBeDefined();
    expect(str._ptr).not.toBe(0n);
  });

  test("NSObject alloc + init", () => {
    objc.import("Foundation");
    const obj = objc.NSObject.alloc()
      .init();
    expect(obj).toBeDefined();
    expect(obj._ptr).not.toBe(0n);
    expect(obj._owned).toBe(true); // alloc → owned
  });

  test("factory method is not owned", () => {
    objc.import("Foundation");
    const str = objc.NSString.stringWithUTF8String_("hello");
    expect(str._owned).toBe(false);
  });

  test("NSStatusBar systemStatusBar", () => {
    objc.import("AppKit");
    const bar = objc.NSStatusBar.systemStatusBar;
    expect(bar).toBeDefined();
    expect(bar._ptr).not.toBe(0n);
  });

  test("NSApplication activationPolicy returns a number", () => {
    objc.import("AppKit");
    const app = objc.NSApplication.sharedApplication;
    const policy = app.activationPolicy();
    expect(typeof policy).toBe("bigint");
  });

  test("NSWindow via Proxy with CGRect HFA — no IMP workaround", () => {
    objc.import("AppKit");
    expect(objc.NSApplication.sharedApplication._ptr).not.toBe(0n);

    // This calls initWithContentRect:styleMask:backing:defer: through objc_msgSend
    // with CGRect as {x, y, width, height} — the runtime expands it into 4 doubles
    // in FP registers d0-d3, matching the ARM64 HFA calling convention.
    const window = objc.NSWindow.alloc()
      .initWithContentRect_styleMask_backing_defer_(
        { x: 100, y: 100, width: 400, height: 300 },
        15,
        2,
        false,
      );
    expect(window).toBeDefined();
    expect(window._ptr).not.toBe(0n);
  });

  test("wrapping an object that is only lent takes nothing from its owner", async () => {
    const { NSMutableArray, NSObject } = objc;
    const array = NSMutableArray.alloc()
      .init();
    const object = NSObject.alloc()
      .init();
    array.addObject(object);
    const count = (): unknown => object.retainCount();
    const before = count();
    for (let i = 0; i < 20; i++) {
      NSObject.wrap(array.lastObject);
      NSObject.wrap(array.lastObject._ptr as unknown as bigint);
    }
    expect(Number(count())).toBeGreaterThan(Number(before));
    for (let i = 0; i < 5; i++) {
      Bun.gc(true);
      await Bun.sleep(1);
    }
    expect(Number(count())).toBeGreaterThanOrEqual(Number(before));
    expect(Number(array.count)).toBe(1); // and the array is still there
  });

  test("a class goes in as itself, or as what `class` gives", () => {
    const { NSString, NSObject, NSView } = objc;
    const text = NSString.stringWithUTF8String("a");
    expect<unknown>(text.isKindOfClass(NSObject)).toBe(true);
    expect<unknown>(text.isKindOfClass(NSObject.class())).toBe(true);
    expect<unknown>(text.isKindOfClass(NSView)).toBe(false);
  });

  test("a const char * that comes back is text, and a char * is where bytes are", () => {
    expect<unknown>(objc.NSString.stringWithUTF8String_("hello").UTF8String).toBe("hello");
    const image = objc.NSBitmapImageRep.alloc()
      .initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
        0n,
        1n,
        1n,
        8n,
        4n,
        true,
        false,
        "NSDeviceRGBColorSpace",
        4n,
        32n,
      );
    expect(typeof (image.bitmapData as unknown)).toBe("bigint");
  });

  test("NSWindow title via Proxy", () => {
    objc.import("AppKit");
    expect(objc.NSApplication.sharedApplication._ptr).not.toBe(0n);

    const window = objc.NSWindow.alloc()
      .initWithContentRect_styleMask_backing_defer_(
        { x: 0, y: 0, width: 200, height: 100 },
        15,
        2,
        false,
      );

    // setTitle: takes an NSString — the runtime auto-converts JS strings
    Reflect.set(window, "title", "Test Window");
    expect<unknown>(window.title.UTF8String).toBe("Test Window");
  });
});
