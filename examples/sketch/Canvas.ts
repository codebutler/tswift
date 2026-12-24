import { NSBezierPath, NSColor, type NSEvent, NSView } from "tswift/objc/AppKit";
import type { NSData } from "tswift/objc/Foundation";

interface Line {
  readonly color: NSColor;
  readonly path: NSBezierPath;
}

type Rect = Parameters<NSView["drawRect"]>[0];

/** A view to draw on: a class of AppKit's, extended in TypeScript. */
export class Canvas extends NSView {
  color = NSColor.systemBlueColor;
  lineWidth = 5;
  private lines: readonly Line[] = [];

  get count(): number {
    return this.lines.length;
  }

  override drawRect(dirty: Rect): void {
    NSColor.textBackgroundColor.setFill();
    NSBezierPath.fillRect(dirty);
    for (const { color, path } of this.lines) {
      color.setStroke();
      path.stroke();
    }
  }

  override mouseDown(event: NSEvent): void {
    const path = NSBezierPath.bezierPath();
    path.lineWidth = this.lineWidth;
    path.lineCapStyle = 1n; // NSLineCapStyleRound
    path.lineJoinStyle = 1n; // NSLineJoinStyleRound
    const point = this.place(event);
    path.moveToPoint(point);
    // A click is a dot.
    path.lineToPoint(point);
    this.show([...this.lines, { color: this.color, path }], "Draw");
  }

  override mouseDragged(event: NSEvent): void {
    this.lines
      .at(-1)
      ?.path.lineToPoint(this.place(event));
    this.needsDisplay = true;
  }

  clear(): void {
    if (this.count > 0) this.show([], "Clear");
  }

  pdf(): NSData {
    return this.dataWithPDFInsideRect(this.bounds);
  }

  private place(event: NSEvent) {
    return this.convertPoint_fromView(event.locationInWindow, null);
  }

  /** Show other lines. Undoing that is showing the last ones, which can be
   *  undone in turn: that is Redo. */
  private show(lines: readonly Line[], name: string): void {
    const before = this.lines;
    this.lines = lines;
    this.needsDisplay = true;
    this.undoManager?.registerUndoWithTarget_handler(this, () => {
      this.show(before, name);
    });
    this.undoManager?.setActionName(name);
  }
}
