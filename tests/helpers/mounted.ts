/** A view in an off-screen window, where SwiftUI runs it as it would any other. */
import { type Pointer, toArrayBuffer } from "bun:ffi";
import type { NSBitmapImageRep } from "tswift/objc/AppKit/NSBitmapImageRep";
import { NSColorSpace } from "tswift/objc/AppKit/NSColorSpace";
import type { NSView } from "tswift/objc/AppKit/NSView";
import { NSWindow } from "tswift/objc/AppKit/NSWindow";
import { runMainLoopUntilIdle } from "tswift/internal/application";
import { hostingView } from "tswift/internal/swiftui/hosting-view";
import type { SwiftValueHolder } from "tswift/internal/value";

export interface Mounted {
  readonly view: NSView;
  readonly window: NSWindow;
  /** Let SwiftUI do what it has to. */
  settle(): void;
  /** What it looks like: the bytes of its pixels. All are zero where nothing is drawn. */
  drawn(): Uint8Array;
  /** The color of one of its pixels: red, green, blue and alpha in sRGB, to 255. */
  color(x: number, y: number): number[];
  close(): void;
}

export function mounted(root: SwiftValueHolder, size = { width: 400, height: 300 }): Mounted {
  const window = NSWindow.alloc()
    .initWithContentRect_styleMask_backing_defer([0, 0, size.width, size.height], 0n, 2n, false);
  const view = hostingView(root);
  const settle = (): void => {
    for (let i = 0; i < 5; i++) runMainLoopUntilIdle(50);
    window.layoutIfNeeded();
  };
  window.contentView = view;
  settle();
  const picture = (): NSBitmapImageRep => {
    settle();
    const { x, y, width, height } = view.bounds;
    const rep = view.bitmapImageRepForCachingDisplayInRect([x, y, width, height])!;
    view.cacheDisplayInRect_toBitmapImageRep([x, y, width, height], rep);
    return rep;
  };
  const bytes = (rep: NSBitmapImageRep): Uint8Array =>
    new Uint8Array(
      toArrayBuffer(Number(rep.bitmapData) as Pointer, 0, Number(rep.bytesPerPlane)),
    ).slice();
  const color = (x: number, y: number): number[] => {
    // A picture is in the colors of the display.
    const rep = picture().bitmapImageRepByConvertingToColorSpace_renderingIntent(
      NSColorSpace.sRGBColorSpace,
      0n,
    )!;
    const start = y * Number(rep.bytesPerRow) + x * 4;
    return [...bytes(rep).subarray(start, start + 4)];
  };
  return {
    view,
    window,
    settle,
    drawn: () => bytes(picture()),
    color,
    close: () => {
      window.contentView = null;
      settle();
    },
  };
}
