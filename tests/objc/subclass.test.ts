/** Classes written in TypeScript that extend an Objective-C one. */
import { dlopen, FFIType } from "bun:ffi";
import { describe, expect, test } from "bun:test";
import { NSButton } from "tswift/objc/AppKit/NSButton";
import type { NSEvent } from "tswift/objc/AppKit/NSEvent";
import { NSImage } from "tswift/objc/AppKit/NSImage";
import { NSView } from "tswift/objc/AppKit/NSView";
import { NSWindow } from "tswift/objc/AppKit/NSWindow";
import { NSMutableArray } from "tswift/objc/Foundation/NSMutableArray";
import { NSString } from "tswift/objc/Foundation/NSString";
import { NSOperation } from "tswift/objc/Foundation/NSOperation";
import { NSObject } from "tswift/objc/ObjCRuntime/NSObject";
import { asObjC, asSwift } from "tswift";
import { NSHostingView, Text } from "tswift/SwiftUI";
import { objc, autoreleasepool } from "tswift/objc";
import { objcMsgSafe } from "tswift/internal/objc/runtime";
import { liveObjectCount } from "tswift/internal/objc/subclass";

type Rect = { x: number; y: number; width: number; height: number };
const FRAME = [0, 0, 40, 20] as const;
const { symbols: libobjc } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_initWeak: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.u64 },
  objc_destroyWeak: { args: [FFIType.ptr], returns: FFIType.void },
  class_getMethodImplementation: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
});

class Canvas extends NSView {
  strokes = 0;
  readonly seen: string[] = [];
  #secret = 7;
  override get acceptsFirstResponder() {
    return true;
  }
  override acceptsFirstMouse() {
    return true;
  }
  override drawRect(rect: Rect) {
    super.drawRect(rect);
    this.strokes += 1;
    this.seen.push(`${this.#secret} ${rect.width}x${rect.height}`);
  }
  override setFrameSize(size: { width: number; height: number }) {
    super.setFrameSize({ width: size.width * 2, height: size.height });
  }
}

/** A class has a name of its own in JavaScript, and an object has not. */
class Named extends NSImage {
  override name() {
    return NSString.stringWithString("mine");
  }
}

/** Collects until nothing more goes, or what is asked is so. */
async function collected(done: () => boolean): Promise<boolean> {
  for (let i = 0; i < 40 && !done(); i++) {
    Bun.gc(true);
    await Bun.sleep(5);
  }
  return done();
}

describe("a class that extends an Objective-C one", () => {
  test("overrides what JavaScript's classes have a property for, `name`", () => {
    const image = new Named();
    expect(String(NSString.wrap(objcMsgSafe(image._ptr, "name"))!.UTF8String)).toBe("mine");
  });

  test("has its methods called by Objective-C, and its fields and private fields there", () => {
    const canvas = Canvas.alloc()
      .initWithFrame([...FRAME])!;
    expect(canvas).toBeInstanceOf(Canvas);
    // AppKit asks it to draw.
    expect(canvas.dataWithPDFInsideRect([0, 0, 40, 20])).not.toBeNull();
    expect(canvas.strokes).toBe(1);
    expect(canvas.seen).toEqual(["7 40x20"]);
    expect(objcMsgSafe(canvas._ptr, "acceptsFirstResponder") & 1n).toBe(1n);
    expect(objcMsgSafe(canvas._ptr, "acceptsFirstMouse:", [0n]) & 1n).toBe(1n);
  });

  test("is one of its superclass, and has what it inherits", () => {
    const canvas = Canvas.alloc()
      .initWithFrame([...FRAME])!;
    expect(canvas.isKindOfClass(NSView)).toBe(true);
    expect(canvas.isKindOfClass(Canvas)).toBe(true);
    expect(canvas).toBeInstanceOf(NSView);
    expect(
      NSButton.alloc()
        .init()
        .isKindOfClass(Canvas),
    ).toBe(false);
    canvas.isHidden = true;
    expect(canvas.isHidden).toBe(true);
  });

  test("super is the superclass's own method, also in one that it extends in turn", () => {
    class Wider extends Canvas {
      override setFrameSize(size: { width: number; height: number }) {
        super.setFrameSize({ width: size.width + 1, height: size.height });
      }
    }
    const wider = Wider.alloc()
      .initWithFrame([...FRAME])!;
    // (10 + 1) * 2, by Objective-C and by TypeScript.
    wider.frame = { x: 0, y: 0, width: 10, height: 5 };
    expect(wider.frame.width).toBe(22);
    wider.setFrameSize({ width: 20, height: 5 });
    expect(wider.frame.width).toBe(42);
  });

  test("overrides a property with an accessor, and super reads and sets it", () => {
    class Titled extends NSWindow {
      set_ = 0;
      override get title(): NSString {
        return super.title;
      }
      override set title(value: NSString | string) {
        this.set_ += 1;
        super.title = value;
      }
    }
    const window = Titled.alloc()
      .init();
    window.title = "first";
    expect([window.title.UTF8String, window.set_]).toEqual(["first", 1]);
    objcMsgSafe(window._ptr, "setTitle:", [objc.nsString("second")]);
    expect([window.title.UTF8String, window.set_]).toEqual(["second", 2]);
  });

  test("can override what makes an object, and be made with new", () => {
    class Named extends NSObject {
      label = "field";
      made = "";
      override init() {
        const self = super.init();
        this.made = `init, ${this.label}`;
        return self;
      }
    }
    expect(
      Named.alloc()
        .init().made,
    ).toBe("init, field");
    class Given extends NSView {
      constructor(readonly name: string) {
        super();
        this.frame = { x: 0, y: 0, width: name.length, height: 1 };
      }
    }
    const given = new Given("four");
    expect([given.name, given.frame.width]).toEqual(["four", 4]);
    expect(new NSView().isHidden).toBe(false);
  });

  test("overrides a class's own methods", () => {
    class Constrained extends NSView {
      static override get requiresConstraintBasedLayout() {
        return !super.requiresConstraintBasedLayout;
      }
    }
    expect(NSView.requiresConstraintBasedLayout).toBe(false);
    expect(Constrained.requiresConstraintBasedLayout).toBe(true);
    expect(objcMsgSafe(Constrained._ptr, "requiresConstraintBasedLayout") & 1n).toBe(1n);
  });

  test("writes a method that a protocol lets the superclass leave out", () => {
    class Target extends NSView {
      ended = 0;
      // Not of NSView, and so not marked `override`.
      wantsPeriodicDraggingUpdates() {
        return false;
      }
      draggingEnded() {
        this.ended += 1;
      }
    }
    const wants = objc.sel("wantsPeriodicDraggingUpdates");
    expect(NSView.instancesRespondToSelector(wants)).toBe(false);
    expect(Target.instancesRespondToSelector(wants)).toBe(true);
    const target = Target.alloc()
      .init();
    objcMsgSafe(target._ptr, "draggingEnded:", [0n]);
    expect(target.ended).toBe(1);
  });

  test("is given a block as a function, and passes it to super", () => {
    const answers: bigint[] = [];
    class Asking extends NSWindow {
      override beginSheet_completionHandler(
        _sheet: NSWindow,
        done: ((answer: bigint) => void) | bigint | null,
      ) {
        if (typeof done === "function") done(7n);
      }
    }
    const window: NSWindow = Asking.alloc()
      .init();
    objc.NSWindow.wrap(window)["beginSheet_completionHandler"]!(
      NSWindow.alloc()
        .init(),
      (answer: bigint) => {
        answers.push(answer);
      },
    );
    // From Objective-C, which has a block.
    const direct = NSWindow.prototype.beginSheet_completionHandler;
    expect(typeof direct).toBe("undefined");
    expect(answers).toEqual([7n]);
  });

  test("one that Key-Value Observing watches still tells it, and is the same object", () => {
    const seen: string[] = [];
    class Observer extends NSObject {
      override observeValueForKeyPath_ofObject_change_context(
        path: NSString | string | null,
        of: { readonly _ptr: bigint } | string | null,
      ) {
        seen.push(`${String((path as NSString).UTF8String)} ${of === canvas}`);
      }
    }
    const canvas = Canvas.alloc()
      .initWithFrame([...FRAME])!;
    const observer = Observer.alloc()
      .init();
    canvas.addObserver_forKeyPath_options_context(observer, "hidden", 0n, 0n);
    canvas.isHidden = true;
    canvas.removeObserver_forKeyPath(observer, "hidden");
    expect(seen).toEqual(["hidden true"]);
    expect(Canvas.wrap(canvas._ptr)).toBe(canvas);
  });

  test("what Objective-C gives back is the object that was made", () => {
    const parent = NSView.alloc()
      .init();
    const canvas = Canvas.alloc()
      .initWithFrame([...FRAME])!;
    parent.addSubview(canvas);
    expect(Canvas.wrap(parent.subviews.objectAtIndex(0n)!)).toBe(canvas);
    expect(canvas.self()).toBe(canvas);
    const list = NSMutableArray.alloc()
      .init();
    list.addObject(canvas);
    expect(list.lastObject === canvas).toBe(true);
  });

  test("one that Objective-C makes has its fields too", () => {
    const made = objcMsgSafe(objcMsgSafe(Canvas._ptr, "alloc"), "init");
    const canvas = Canvas.wrap(made, "retained");
    expect(canvas.strokes).toBe(0);
    canvas.dataWithPDFInsideRect([0, 0, 1, 1]);
    expect(Canvas.wrap(made)).toBe(canvas);
  });

  test("a name that only a private method has is not an override", () => {
    const has = (cls: { readonly _ptr: bigint }, name: string): bigint =>
      libobjc.class_getMethodImplementation(cls._ptr, objc.sel(name)) as bigint;
    class Rounded extends NSView {
      cornerRadius() {
        return 5;
      }
      override layout() {
        super.layout();
      }
    }
    expect(NSView.instancesRespondToSelector(objc.sel("cornerRadius"))).toBe(true);
    expect(has(Rounded, "cornerRadius")).toBe(has(NSView, "cornerRadius"));
    expect(has(Rounded, "layout")).not.toBe(has(NSView, "layout"));
    expect(
      Rounded.alloc()
        .init()
        .cornerRadius(),
    ).toBe(5);
  });

  test("what cannot be overridden so says why", () => {
    class Field extends NSView {
      override needsDisplay = true;
    }
    expect(() => Field.alloc()).toThrow("'needsDisplay' is a property of NSView");
    class Method extends NSObject {
      override dealloc() {
        /* nothing */
      }
    }
    expect(() => Method.alloc()).toThrow("'dealloc' cannot be overridden");
  });
});

describe("an object of a class written in TypeScript", () => {
  test("keeps its fields as long as Objective-C keeps it", async () => {
    const parent = NSView.alloc()
      .init();
    (() => {
      const canvas = Canvas.alloc()
        .initWithFrame([...FRAME])!;
      canvas.strokes = 41;
      parent.addSubview(canvas);
    })();
    for (let i = 0; i < 6; i++) {
      Bun.gc(true);
      await Bun.sleep(5);
    }
    const back = Canvas.wrap(parent.subviews.objectAtIndex(0n)!);
    expect(back.strokes).toBe(41);
    back.dataWithPDFInsideRect([0, 0, 1, 1]);
    expect(back.strokes).toBe(42);
  });

  test("is let go when neither side has it", async () => {
    const before = liveObjectCount();
    const weak = new BigUint64Array(1);
    autoreleasepool(() => {
      const parent = NSView.alloc()
        .init();
      const canvas = Canvas.alloc()
        .initWithFrame([...FRAME])!;
      parent.addSubview(canvas);
      libobjc.objc_initWeak(weak, canvas._ptr);
      canvas.removeFromSuperview();
    });
    expect(await collected(() => liveObjectCount() <= before && weak[0] === 0n)).toBe(true);
  });

  test("is its superclass's while it goes, when its fields are gone", async () => {
    const before = liveObjectCount();
    let calls = 0;
    class Counted extends NSView {
      override viewWillMoveToSuperview(to: NSView | null) {
        calls += 1;
        super.viewWillMoveToSuperview(to);
      }
    }
    autoreleasepool(() => {
      const inner = Counted.alloc()
        .init();
      Counted.alloc()
        .init()
        .addSubview(inner);
    });
    expect(calls).toBe(1);
    expect(await collected(() => liveObjectCount() <= before)).toBe(true);
  });

  test("one that Objective-C made and lets go is let go here", async () => {
    const before = liveObjectCount();
    for (let i = 0; i < 20; i++) {
      const made = objcMsgSafe(objcMsgSafe(Canvas._ptr, "alloc"), "init");
      autoreleasepool(() => {
        objcMsgSafe(made, "acceptsFirstResponder");
      });
      objcMsgSafe(made, "release");
    }
    expect(liveObjectCount()).toBeGreaterThan(before);
    expect(await collected(() => liveObjectCount() <= before + 1)).toBe(true);
  });

  test("is not asked anything when its initializer gave nil, which frees it", async () => {
    const before = liveObjectCount();
    class Picture extends NSImage {
      name_ = "fields";
    }
    const failed = Picture.alloc();
    expect(failed.initWithContentsOfFile("/nowhere/at/all.png")).toBeNull();
    expect(liveObjectCount()).toBe(before);
    expect(failed.name_).toBe("fields");
    expect(() => failed.size).toThrow("Picture is gone");
    expect(await collected(() => liveObjectCount() <= before)).toBe(true);
  });

  test("has one reference after an initializer written in TypeScript, whoever calls it", () => {
    const weak = new BigUint64Array(1);
    let calls = 0;
    class Made extends NSView {
      override initWithFrame(frame: Parameters<NSView["initWithFrame"]>[0]) {
        calls += 1;
        const made = super.initWithFrame(frame);
        expect(made).toBe(this);
        return made;
      }
    }
    // `-[NSView init]` calls `initWithFrame:`.
    const make = [
      () =>
        Made.alloc()
          .initWithFrame([...FRAME])!,
      () =>
        Made.alloc()
          .init(),
      () => new Made(),
      () => Made.wrap(objcMsgSafe(objcMsgSafe(Made._ptr, "alloc"), "init"), "retained"),
    ];
    for (const one of make) {
      const made = autoreleasepool(one);
      libobjc.objc_initWeak(weak, made._ptr);
      expect(weak[0]).toBe(made._ptr);
      expect(made.retainCount()).toBe(1n);
      // Or it would be written to when the object goes, and `weak` be gone.
      libobjc.objc_destroyWeak(weak);
    }
    expect(calls).toBe(4);
  });

  test("can have an initializer written in TypeScript fail, by itself or in super", () => {
    class Refused extends NSView {
      override init(): this {
        return null as never;
      }
    }
    class Unread extends NSImage {
      after = "";
      override initWithContentsOfFile(path: NSString | string) {
        const made = super.initWithContentsOfFile(path);
        this.after = String(made);
        return made;
      }
    }
    expect(
      Refused.alloc()
        .init(),
    ).toBeNull();
    const unread = Unread.alloc();
    expect(unread.initWithContentsOfFile("/nowhere/at/all.png")).toBeNull();
    expect(unread.after).toBe("null");
    expect(() => unread._ptr).toThrow("Unread is gone");
  });

  test("retain and release leave the reference that TypeScript has", async () => {
    const weak = new BigUint64Array(1);
    const before = liveObjectCount();
    await (async () => {
      const canvas = Canvas.alloc()
        .initWithFrame([...FRAME])!;
      libobjc.objc_initWeak(weak, canvas._ptr);
      canvas.release();
      canvas.retain();
      expect(canvas.retainCount()).toBe(2n);
      canvas.release();
      canvas.release();
      expect(canvas.retainCount()).toBe(1n);
      Bun.gc(true);
      await Bun.sleep(5);
      expect(weak[0]).toBe(canvas._ptr);
    })();
    expect(await collected(() => liveObjectCount() <= before && weak[0] === 0n)).toBe(true);
  });

  test("many can come and go", async () => {
    const before = liveObjectCount();
    for (let i = 0; i < 200; i++)
      autoreleasepool(() => {
        Canvas.alloc()
          .initWithFrame([...FRAME]);
      });
    expect(await collected(() => liveObjectCount() <= before + 5)).toBe(true);
  });

  test("runs on the JavaScript thread, whichever calls", async () => {
    let ran = "";
    class Work extends NSOperation {
      override main() {
        ran = this.isFinished ? "late" : "main";
      }
    }
    const work = Work.alloc()
      .init();
    const { NSOperationQueue } = await import("tswift/objc/Foundation/NSOperationQueue");
    const queue = NSOperationQueue.alloc()
      .init();
    queue.addOperation(work);
    for (let i = 0; i < 200 && !work.isFinished; i++) await Bun.sleep(5);
    expect(ran).toBe("main");
  });
});

describe("a class that extends one of Swift's", () => {
  class Host extends asObjC(NSHostingView, NSView) {
    clicks = 0;
    override mouseDown(_event: NSEvent) {
      this.clicks += 1;
    }
    override acceptsFirstMouse() {
      return !super.acceptsFirstMouse(null);
    }
  }

  test("is made as Swift's is, and overrides its methods", () => {
    const host = new Host({ rootView: Text("hello") });
    expect(host.fittingSize.width).toBeGreaterThan(10);
    objcMsgSafe(host._ptr, "mouseDown:", [0n]);
    expect(host.clicks).toBe(1);
    const plain = asObjC(NSHostingView({ rootView: Text("hello") }), NSView);
    expect(host.acceptsFirstMouse()).toBe(!plain.acceptsFirstMouse(null));
    expect(objcMsgSafe(host._ptr, "acceptsFirstMouse:", [0n])).not.toBe(
      objcMsgSafe(plain._ptr, "acceptsFirstMouse:", [0n]),
    );
  });

  test("still has Swift's members", () => {
    const host = new Host({ rootView: Text("hello, hello, hello") });
    const wide = host.fittingSize.width;
    asSwift(host, NSHostingView).rootView = Text("a");
    expect(host.fittingSize.width).toBeLessThan(wide);
    // Another type of content, and so another class.
    expect(new Host({ rootView: Text("a").padding() }).fittingSize.width).toBeGreaterThan(
      host.fittingSize.width,
    );
  });
});
