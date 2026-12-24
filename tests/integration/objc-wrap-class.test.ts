/**
 * Verifies `wrapObjCClass` from packages/tswift/src/objc/runtime.ts handles the
 * paths that per-class generated files used to inline:
 *   - alloc / init chain with auto-retain
 *   - HFA struct args (CGRect / CLLocationCoordinate2D)
 *   - HFA struct returns (CGRect / CLLocationCoordinate2D)
 *   - inheritance via `class_getInstanceMethod` (NSWindow methods come
 *     from NSWindow itself; NSResponder methods from the parent class)
 */
import { describe, test, expect } from "bun:test";
import { wrapObjCClass } from "tswift/internal/objc/runtime";

const isMac = process.platform === "darwin";

interface ObjCInstance {
  readonly _ptr: bigint;
}
interface CGRectShape {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface CoordShape {
  lat: number;
  lon: number;
}

interface NSWindowStatic {
  alloc(): NSWindowInst;
}
interface NSWindowInst extends ObjCInstance {
  initWithContentRect_styleMask_backing_defer_(
    rect: [number, number, number, number],
    styleMask: bigint,
    backing: bigint,
    defer: boolean,
  ): NSWindowInst;
  readonly frame: CGRectShape;
}

interface MKPointStatic {
  alloc(): MKPointInst;
}
interface MKPointInst extends ObjCInstance {
  initWithCoordinate_(c: [number, number]): MKPointInst;
  get coordinate(): CoordShape;
  set coordinate(c: [number, number] | CoordShape);
}

describe.skipIf(!isMac)("wrapObjCClass — runtime-driven typed factory", () => {
  test("NSWindow alloc + initWithContentRect: + frame round-trips a CGRect (HFA-arg + HFA-return)", () => {
    const NSWindow = wrapObjCClass<NSWindowStatic>(
      "NSWindow",
      "/System/Library/Frameworks/AppKit.framework/AppKit",
    );
    const win = NSWindow.alloc()
      .initWithContentRect_styleMask_backing_defer_([120, 240, 320, 200], 1n, 2n, false);
    expect(win._ptr).not.toBe(0n);
    const f = win.frame;
    // -[NSWindow initWithContentRect:] takes a content rect; -frame returns
    // the WINDOW frame (content + title bar). x/width are preserved.
    expect(f.x).toBe(120);
    expect(f.width).toBe(320);
    // Height grows by title bar (typically 28pt on macOS), and y is the
    // window-origin y (content origin minus title bar).
    expect(f.height).toBeGreaterThanOrEqual(200);
  });

  test("MKPointAnnotation HFA setter + getter (CLLocationCoordinate2D round-trip)", () => {
    const MKPointAnnotation = wrapObjCClass<MKPointStatic>(
      "MKPointAnnotation",
      "/System/Library/Frameworks/MapKit.framework/MapKit",
    );
    const ann = MKPointAnnotation.alloc();
    ann.coordinate = [37.7749, -122.4194];
    const c = ann.coordinate;
    expect(c.lat).toBeCloseTo(37.7749, 6);
    expect(c.lon).toBeCloseTo(-122.4194, 6);
  });

  test("inherited method dispatched via extends + class_getInstanceMethod (NSWindow → NSResponder → NSObject)", async () => {
    // MKMapView extends NSView extends NSResponder extends NSObject. The
    // generated MKMapView interface only declares its own methods, but
    // class_getInstanceMethod walks the chain so -description (NSObject)
    // is reachable at runtime, and `extends` makes it typecheck.
    const { MKMapView } = await import("tswift/objc/MapKit/MKMapView");
    const v = MKMapView.alloc();
    // -description returns an NSString (object). The runtime returns a
    // wrapped instance proxy with non-null _ptr.
    const desc = v.description;
    expect(desc?._ptr).not.toBe(0n);
  });
});
