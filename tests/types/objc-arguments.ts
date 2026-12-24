/** What an Objective-C method is given has the header's type. `tsc` checks this
 *  file; nothing runs it. */
import { NSColor } from "tswift/objc/AppKit/NSColor";
import { NSTextField } from "tswift/objc/AppKit/NSTextField";
import { NSView } from "tswift/objc/AppKit/NSView";
import { NSWindow } from "tswift/objc/AppKit/NSWindow";
import { makeNSWindowDelegate } from "tswift/objc/AppKit/protocols/NSWindowDelegate";
import { CLLocationManager } from "tswift/objc/CoreLocation/CLLocationManager";
import { makeCLLocationManagerDelegate } from "tswift/objc/CoreLocation/protocols/CLLocationManagerDelegate";
import { NSArray } from "tswift/objc/Foundation/NSArray";
import { NSMutableArray } from "tswift/objc/Foundation/NSMutableArray";
import { NSNumber } from "tswift/objc/Foundation/NSNumber";
import { NSString } from "tswift/objc/Foundation/NSString";

const window = NSWindow.alloc()
  .init();
const view = NSView.alloc()
  .init();

// A class, or one that inherits from it.
view.addSubview(
  NSTextField.alloc()
    .init(),
);
// @ts-expect-error A colour is not a view.
view.addSubview(NSColor.redColor);
// @ts-expect-error Nor is any object.
view.addSubview({ _ptr: 1n });
// @ts-expect-error The header says that it is not nil.
view.addSubview(null);
window.contentView = view;
window.contentView = null;
// @ts-expect-error A window is not a view.
window.contentView = window;

// A string is an `NSString`, and what that conforms to, but nothing else.
window.title = "a";
window.title = NSString.stringWithString("a");
// @ts-expect-error A title cannot be nil.
window.title = null;
// @ts-expect-error A string is not a view.
view.addSubview("a");
NSMutableArray.alloc()
  .init()
  .addObject("a");
NSMutableArray.alloc()
  .init()
  .addObject(view);

// A protocol: what `make…` gives, or an object of a class that has its methods.
window.delegate = makeNSWindowDelegate({});
CLLocationManager.alloc()
  .init().delegate = makeCLLocationManagerDelegate({});
// @ts-expect-error A number is no appearance.
view.appearance = NSNumber.numberWithInt(1);

// An array made here does not say what it is of, and is taken.
view.subviews = NSArray.arrayWithObject(view);
