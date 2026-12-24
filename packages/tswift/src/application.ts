/** NSApplication's event loop, driven from JavaScript. */
import { dlopen, FFIType, JSCallback } from "bun:ffi";
import { NSApplication } from "../generated/objc/AppKit/NSApplication";
import { NSEvent } from "../generated/objc/AppKit/NSEvent";
import { NSDate } from "../generated/objc/Foundation/NSDate";
import { NSString } from "../generated/objc/Foundation/NSString";
import { autoreleasepool, objc } from "./objc";
import { forgetDeadlines, makeAlarm, nextDeadline, noteTimers, turnBun } from "./runtime/bun-loop";
import { onEntry } from "./runtime/entry";
import { mainQueue } from "./runtime/main-queue";

/** Whether windows open without a Dock icon and without taking focus unless
 *  told otherwise, as they must while tests run. */
export function defaultSilentWindows(): boolean {
  return (
    process.env.TSWIFT_SILENT_WINDOWS === "1" ||
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.BUN_TEST)
  );
}

export interface LaunchOptions {
  /** Run without a Dock icon and without taking focus, as tests must. By
   *  default, when `TSWIFT_SILENT_WINDOWS=1` or under a test runner. */
  readonly silent?: boolean;
}

export interface App {
  /** Handle events until the app quits. */
  run(): Promise<never>;
}

/** Start an app whose windows are AppKit's own. One of SwiftUI's scenes is
 *  started by `launchScenes`.
 *
 *  AppKit asks `applicationShouldTerminateAfterLastWindowClosed` only in its own
 *  `run`, which this does not stay in. Quit in the window's `windowWillClose`. */
export function launchApp(options: LaunchOptions = {}): App {
  const silent = appear(options);
  startApplication();
  // Those that are started before `run` too.
  noteTimers();
  if (!silent) NSApplication.sharedApplication.activateIgnoringOtherApps(true);
  return { run: () => runEvents() };
}

/** Give the app its place in the Dock, or none if it is to be silent, and say
 *  which. */
export function appear({ silent = defaultSilentWindows() }: LaunchOptions): boolean {
  NSApplication.sharedApplication.setActivationPolicy(silent ? 1n : 0n);
  return silent;
}

/** The most that an app sleeps, in milliseconds. It wakes by itself for all it
 *  knows of; this is for timers that it cannot (`noteTimers`), which can be late
 *  by so much. */
const LONGEST_SLEEP = 50;
/** The same if bun's queue is not where it was: then nothing wakes it for bun. */
const LONGEST_BLIND_SLEEP = 4;

let turned = 0;

/** How many turns the app's loop has had. For tests. */
export function turns(): number {
  return turned;
}

/**
 * Handle events until the app quits.
 *
 * Not `-[NSApplication run]`: bun's event loop would never have a turn, and
 * nothing can give it one from within. So the two take turns. The app sleeps in
 * AppKit, where a Swift app does too, and wakes for an event, when bun has
 * something to do, when a timer is due, and after native code has called
 * JavaScript, which may have left a promise for bun.
 */
export async function runEvents(longest = LONGEST_SLEEP): Promise<never> {
  noteTimers();
  mainQueue().handOver();

  const app = NSApplication.sharedApplication;
  const nothing =
    NSEvent.otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
      15n, // NSEventTypeApplicationDefined
      [0, 0],
      0n,
      0,
      0n,
      null,
      0,
      0n,
      0n,
    )!;
  let asleep = false;
  const wake = (): void => {
    if (!asleep) return;
    asleep = false;
    app.postEvent_atStart(nothing, true);
  };
  onEntry(wake);
  const alarm = await makeAlarm(wake);
  const most = alarm.hearsBun ? longest : LONGEST_BLIND_SLEEP;
  for (;;) {
    const ms = Math.min(most, Math.max(0, nextDeadline() - performance.now()));
    asleep = true;
    if (ms > 0) alarm.set(ms);
    handleEvent(ms > 0 ? Infinity : 0, () => {
      asleep = false;
    });
    const began = performance.now();
    await turnBun();
    forgetDeadlines(began);
    turned++;
  }
}

/**
 * Finish launching, and set up what only `-[NSApplication run]` does.
 *
 * AppKit lays windows out from an update cycle that `run` starts, and nothing
 * else public does. Without it, what an event changed is laid out at another
 * moment than in a Swift app, and some of it at another size. The cycle outlives
 * `run`, so entering it once is enough. The periodic events are there to wake
 * it: `stop:` takes effect only after an event.
 */
export function startApplication(): void {
  const app = NSApplication.sharedApplication;
  app.performSelector_withObject_afterDelay(objc.sel("stop:"), null, 0);
  NSEvent.startPeriodicEventsAfterDelay_withPeriod(0, 0.001);
  app.run();
  NSEvent.stopPeriodicEvents();
}

/**
 * Handle one event, waiting up to `seconds` for it, as each turn of
 * `-[NSApplication run]` does. False if none came. `onAwake` is called between
 * the two.
 *
 * An app waits here and not between calls. AppKit and SwiftUI update when the
 * run loop is about to wait; if it only ever polls and leaves, SwiftUI updates
 * on the way out instead, sometimes before AppKit's update cycle has.
 *
 * One autorelease pool per event, also as `run` does. Without it, everything
 * AppKit and SwiftUI autorelease while handling events is never released.
 */
export function handleEvent(seconds: number, onAwake?: () => void): boolean {
  const app = NSApplication.sharedApplication;
  return autoreleasepool(() => {
    const event = app.nextEventMatchingMask_untilDate_inMode_dequeue(
      0xffffffffffffffffn,
      seconds === Infinity
        ? NSDate.distantFuture
        : seconds > 0
          ? NSDate.dateWithTimeIntervalSinceNow(seconds)
          : null,
      "kCFRunLoopDefaultMode",
      true,
    );
    onAwake?.();
    if (event) app.sendEvent(event);
    app.updateWindows();
    return event !== null;
  });
}

/** Handle every event waiting for NSApplication, then return. */
export function pumpEvents(): void {
  while (handleEvent(0));
}

const { u64, void: nothing, f64, i8, i64, i32 } = FFIType;
let foundation: ReturnType<typeof openCoreFoundation> | null = null;

function openCoreFoundation() {
  return dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFRunLoopAddObserver: { args: [u64, u64, u64], returns: nothing },
    CFRunLoopRemoveObserver: { args: [u64, u64, u64], returns: nothing },
    CFRunLoopGetMain: { args: [], returns: u64 },
    CFRunLoopObserverCreate: { args: [u64, u64, i8, i64, u64, u64], returns: u64 },
    CFRunLoopRunInMode: { args: [u64, f64, i8], returns: i32 },
    CFRunLoopStop: { args: [u64], returns: nothing },
    CFRelease: { args: [u64], returns: nothing },
  }).symbols;
}

/** `kCFRunLoopBeforeWaiting`, CFRunLoop.h. */
const BEFORE_WAITING = 1n << 5n;

/**
 * Run the main run loop until it is about to wait, which is when SwiftUI and
 * AppKit have done all they had to, or until `budgetMs` have passed. True if
 * it got there. A program that shows no windows of its own, such as a test,
 * uses this to have views laid out.
 */
export function runMainLoopUntilIdle(budgetMs = 500): boolean {
  const cf = (foundation ??= openCoreFoundation());
  const main = cf.CFRunLoopGetMain();
  const mode = NSString.stringWithUTF8String("kCFRunLoopDefaultMode")!;
  let idle = false;
  const waiting = new JSCallback(
    () => {
      idle = true;
      cf.CFRunLoopStop(main);
    },
    { args: [u64, u64, u64], returns: nothing },
  );
  const observer = cf.CFRunLoopObserverCreate(
    0n,
    BEFORE_WAITING,
    0,
    0n,
    BigInt(Number(waiting.ptr)),
    0n,
  );
  cf.CFRunLoopAddObserver(main, observer, mode._ptr);
  try {
    // What the run loop does here autoreleases too.
    autoreleasepool(() => cf.CFRunLoopRunInMode(mode._ptr, budgetMs / 1000, 0));
  } finally {
    cf.CFRunLoopRemoveObserver(main, observer, mode._ptr);
    cf.CFRelease(observer);
    waiting.close();
  }
  return idle;
}
