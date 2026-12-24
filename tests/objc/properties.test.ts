/** A property of an Objective-C class is one in TypeScript, and what a method
 *  gives has the type and the members of its class. */
import { describe, expect, test } from "bun:test";
import { NSColor } from "tswift/objc/AppKit/NSColor";
import { NSView } from "tswift/objc/AppKit/NSView";
import { CLLocationManager } from "tswift/objc/CoreLocation/CLLocationManager";
import { makeCLLocationManagerDelegate } from "tswift/objc/CoreLocation/protocols/CLLocationManagerDelegate";
import { NSBundle } from "tswift/objc/Foundation/NSBundle";
import { NSDateFormatter } from "tswift/objc/Foundation/NSDateFormatter";
import { NSMutableArray } from "tswift/objc/Foundation/NSMutableArray";
import { NSOperationQueue } from "tswift/objc/Foundation/NSOperationQueue";
import { NSString } from "tswift/objc/Foundation/NSString";
import { NSUserDefaults } from "tswift/objc/Foundation/NSUserDefaults";
import { objc } from "tswift/objc";
import { givesAway } from "tswift/internal/objc/members";

describe("a property", () => {
  test("is read, and set to a string, an object or nil", () => {
    const queue = NSOperationQueue.alloc()
      .init();
    queue.name = "first";
    expect(queue.name?.UTF8String).toBe("first");
    queue.name = NSString.stringWithUTF8String("second");
    expect(queue.name?.UTF8String).toBe("second");
    const formatter = NSDateFormatter.alloc()
      .init();
    formatter.calendar = null;
    formatter.dateFormat = "yyyy";
    expect(formatter.dateFormat?.UTF8String).toBe("yyyy");
  });

  test("goes by the name of what reads it", () => {
    const view = NSView.alloc()
      .init();
    expect(view.isHidden).toBe(false);
    view.isHidden = true;
    expect(view.isHidden).toBe(true);
  });

  test("can be a struct, set as it is read", () => {
    const view = NSView.alloc()
      .init();
    view.frame = { x: 1, y: 2, width: 30, height: 40 };
    expect(view.frame).toEqual({ x: 1, y: 2, width: 30, height: 40 });
    view.frame = [5, 6, 7, 8];
    expect(view.frame).toEqual({ x: 5, y: 6, width: 7, height: 8 });
  });

  test("can be of the class", () => {
    expect(NSBundle.mainBundle.bundlePath.UTF8String).toStartWith("/");
    expect(NSUserDefaults.standardUserDefaults._ptr).not.toBe(0n);
  });

  test("is one where a class that no header has implements it", () => {
    const array = NSMutableArray.array();
    expect(array.count).toBe(0n);
    array.addObject("a");
    expect(array.count).toBe(1n);
    expect(objc.NSMutableArray.array().count as unknown).toBe(0n);
  });

  test("cannot be set if it is read-only, nor can a method or what there is not", () => {
    const array: Record<string, unknown> = NSMutableArray.array() as never;
    expect(() => {
      array.count = 1n;
    }).toThrow("count");
    expect(() => {
      array.addObject = 1n;
    }).toThrow("addObject");
    expect(() => {
      array.nothing = 1n;
    }).toThrow("nothing");
  });

  test("has no function that sets it", () => {
    const queue = NSOperationQueue.alloc()
      .init() as unknown as { setName(name: string): void };
    expect(() => queue.setName("a")).toThrow("name");
  });
});

describe("what a method gives", () => {
  test("has the members of its class", () => {
    const view = NSView.alloc()
      .init();
    const child = NSView.alloc()
      .init();
    view.addSubview(child);
    expect(child.superview?.subviews.count).toBe(1n);
    expect(child.window).toBeNull();
    expect(
      NSColor.redColor.colorUsingColorSpace(NSColor.whiteColor.colorSpace)?.numberOfComponents,
    ).toBe(2n);
  });

  test("lacks what a protocol says it may lack", () => {
    const manager = CLLocationManager.alloc()
      .init();
    const made = makeCLLocationManagerDelegate({
      locationManagerDidPauseLocationUpdates: () => {},
    });
    manager.delegate = made;
    expect(manager.delegate?.locationManagerDidPauseLocationUpdates).toBeFunction();
    expect(manager.delegate?.locationManagerDidResumeLocationUpdates).toBeUndefined();
  });

  test("is owned by the caller if the first word of the selector says so", () => {
    for (const owning of [
      "alloc",
      "new",
      "newWindow",
      "copy",
      "copyWithZone:",
      "mutableCopy",
      "init",
      "initWithFrame:",
      "_newThing",
    ])
      expect(givesAway(owning, false)).toBe(true);
    for (const lent of [
      "copyright",
      "newlines",
      "initialFirstResponder",
      "newsstand",
      "allocations",
      "window",
      "initialize",
    ])
      expect(givesAway(lent, false)).toBe(false);
    // Only an instance can be initialized.
    expect(givesAway("initWithName:", true)).toBe(false);
    expect(givesAway("newWindow", true)).toBe(true);
  });
});
