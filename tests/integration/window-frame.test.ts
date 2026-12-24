/** AppKit taking and giving rectangles, on a display. */
import { expect, test } from "bun:test";
import { NSWindow } from "tswift/objc/AppKit/NSWindow";

test("a window has the frame it was made with, and AppKit keeps one that fits the screen", () => {
  const window = NSWindow.alloc()
    .initWithContentRect_styleMask_backing_defer([100, 200, 640, 480], 0n, 2n, false)!;
  // Nobody closes it.
  window.isReleasedWhenClosed = false;
  expect(window.frame).toEqual({ x: 100, y: 200, width: 640, height: 480 });
  expect(window.constrainFrameRect_toScreen(window.frame, window.screen)).toEqual({
    x: 100,
    y: 200,
    width: 640,
    height: 480,
  });
  window.setFrame_display({ x: 120, y: 210, width: 300, height: 250 }, false);
  expect(window.frame).toEqual({ x: 120, y: 210, width: 300, height: 250 });
});
