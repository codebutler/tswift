/** The AppKit example, with the events a mouse sends, in a window off screen. */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NSColor, NSEvent, NSWindow } from "tswift/objc/AppKit";
import { NSURL } from "tswift/objc/Foundation";
import { Canvas } from "@examples/sketch/Canvas";
import { PushButton, WidthSlider } from "@examples/sketch/controls";
import { sketchWindow } from "@examples/sketch/SketchApp";

const DOWN = 1n;
const DRAGGED = 6n;

function drawn(...points: [number, number][]): { window: NSWindow; canvas: Canvas } {
  const canvas = new Canvas();
  const window = NSWindow.alloc()
    .initWithContentRect_styleMask_backing_defer([0, 0, 200, 100], 0n, 2n, false);
  window.isReleasedWhenClosed = false;
  window.contentView = canvas;
  draw(canvas, ...points);
  return { window, canvas };
}

function draw(canvas: Canvas, ...points: [number, number][]): void {
  points.forEach((point, i) => {
    const event =
      NSEvent.mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        i === 0 ? DOWN : DRAGGED,
        point,
        0n,
        0,
        0n,
        null,
        0n,
        1n,
        1,
      )!;
    if (i === 0) canvas.mouseDown(event);
    else canvas.mouseDragged(event);
  });
}

/** Whether there is red at a point of what the view draws. */
function isRed(canvas: Canvas, x: number, y: number): boolean {
  const image = canvas.bitmapImageRepForCachingDisplayInRect(canvas.bounds)!;
  canvas.cacheDisplayInRect_toBitmapImageRep(canvas.bounds, image);
  const scale = Number(image.pixelsWide) / canvas.bounds.width;
  const color = image.colorAtX_y(BigInt(x * scale), BigInt((canvas.bounds.height - y) * scale))!;
  return color.redComponent > 0.8 && color.greenComponent < 0.5;
}

test("a drag of the mouse draws a line in the chosen color", () => {
  const { canvas } = drawn();
  canvas.color = NSColor.redColor;
  canvas.lineWidth = 10;
  expect(isRed(canvas, 100, 50)).toBe(false);
  draw(canvas, [20, 50], [180, 50]);
  expect(isRed(canvas, 100, 50)).toBe(true);
  expect(isRed(canvas, 100, 80)).toBe(false);
});

test("a click draws a dot", () => {
  const { canvas } = drawn();
  canvas.color = NSColor.redColor;
  canvas.lineWidth = 10;
  draw(canvas, [50, 50]);
  expect(isRed(canvas, 50, 50)).toBe(true);
});

test("each line, and clearing them, can be undone and done again", () => {
  const { window, canvas } = drawn([10, 10], [50, 50]);
  const undo = window.undoManager!;
  // Each event is a group of its own in an app, as the run loop ends between two.
  undo.groupsByEvent = false;
  undo.removeAllActions();
  const grouped = (change: () => void): void => {
    undo.beginUndoGrouping();
    change();
    undo.endUndoGrouping();
  };
  grouped(() => draw(canvas, [60, 10], [90, 50]));
  expect(canvas.count).toBe(2);
  grouped(() => canvas.clear());
  expect(canvas.count).toBe(0);
  undo.undo();
  expect(canvas.count).toBe(2);
  undo.undo();
  expect(canvas.count).toBe(1);
  undo.redo();
  expect(canvas.count).toBe(2);
});

test("the drawing is saved as a PDF", async () => {
  const { canvas } = drawn([10, 10], [50, 50]);
  const folder = mkdtempSync(join(tmpdir(), "sketch-"));
  try {
    const file = join(folder, "Sketch.pdf");
    expect(
      canvas
        .pdf()
        .writeToURL_atomically(NSURL.fileURLWithPath(file), true),
    ).toBe(true);
    expect(
      (
        await Bun.file(file)
          .text()
      ).slice(0, 5),
    ).toBe("%PDF-");
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("closing the window quits the app", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      "./tests/integration/helpers/close-window.ts",
      "examples/sketch/SketchApp.ts",
    ],
    { stderr: "pipe", env: { ...process.env, TSWIFT_SILENT_WINDOWS: "1" } },
  );
  expect(await child.exited, await new Response(child.stderr).text()).toBe(0);
}, 30_000);

test("controls run a function", () => {
  const widths: number[] = [];
  let pressed = 0;
  const button = new PushButton("Clear", () => {
    pressed += 1;
  });
  button.performClick(null);
  expect(pressed).toBe(1);
  const slider = new WidthSlider(1, 21, 11, (width) => {
    widths.push(width);
  });
  slider.accessibilityPerformIncrement();
  expect(widths).toHaveLength(1);
  expect(widths[0]).toBeGreaterThan(11);
});

test("the toolbar has the controls", () => {
  const window = sketchWindow();
  const { items } = window.toolbar!;
  const labels = Array.from(
    { length: Number(items.count) },
    (_, i) => items.objectAtIndex(BigInt(i)).label.UTF8String,
  );
  expect(labels.filter(Boolean)).toEqual(["Color", "Width", "Clear", "Save"]);
  expect(window.contentView).toBeInstanceOf(Canvas);
});
