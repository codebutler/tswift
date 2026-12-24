/**
 * AppKit's controls, telling a TypeScript function what happened.
 *
 * A control sends its action to a target, and a class written in TypeScript has
 * no selector of its own to be one. But the control sends it through a method of
 * itself, `sendAction:to:`, and that can be overridden.
 */
import { NSButton, type NSColor, NSColorWell, NSSlider } from "tswift/objc/AppKit";

export class PushButton extends NSButton {
  constructor(
    title: string,
    private readonly onPress: () => void,
  ) {
    super();
    this.title = title;
    this.bezelStyle = 1n; // NSBezelStylePush
  }

  override sendAction_to(): boolean {
    this.onPress();
    return true;
  }
}

export class WidthSlider extends NSSlider {
  constructor(
    least: number,
    most: number,
    width: number,
    private readonly onChange: (width: number) => void,
  ) {
    super();
    this.frame = [0, 0, 120, 28];
    this.minValue = least;
    this.maxValue = most;
    this.doubleValue = width;
  }

  override sendAction_to(): boolean {
    this.onChange(this.doubleValue);
    return true;
  }
}

export class ColorWell extends NSColorWell {
  constructor(
    color: NSColor,
    private readonly onChange: (color: NSColor) => void,
  ) {
    super();
    this.frame = [0, 0, 44, 28];
    this.color = color;
  }

  override sendAction_to(): boolean {
    this.onChange(this.color);
    return true;
  }
}
