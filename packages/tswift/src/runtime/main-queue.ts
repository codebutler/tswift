/**
 * Keeps the main dispatch queue moving while Swift tasks need it.
 *
 * Swift runs `@MainActor` code on the main dispatch queue, which only
 * CoreFoundation's run loop drains. bun's own event loop does not, so while
 * something waits for a task a timer gives the run loop short turns.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { autoreleasepool } from "../objc/autorelease-pool";

const UTF8 = 0x08000100;
const INTERVAL_MS = 2;

export interface MainQueue {
  /** Something now waits for a task. */
  acquire(): void;
  /** It no longer does. */
  release(): void;
  /** From now on an app does it: AppKit runs what is in the queue. */
  handOver(): void;
  /** Run what is in the queue. */
  turn(): void;
}

let made: MainQueue | null = null;

export function mainQueue(): MainQueue {
  if (made) return made;
  const { symbols } = dlopen(
    "/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation",
    {
      CFRunLoopRunInMode: { args: [FFIType.u64, FFIType.f64, FFIType.i8], returns: FFIType.i32 },
      CFStringCreateWithCString: {
        args: [FFIType.u64, FFIType.ptr, FFIType.u32],
        returns: FFIType.u64,
      },
    },
  );
  const mode = symbols.CFStringCreateWithCString(
    0n,
    ptr(Buffer.from("kCFRunLoopDefaultMode\0")),
    UTF8,
  );
  let waiting = 0;
  let handedOver = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  // Never waits: JavaScript stands still meanwhile, and so does every closure and
  // async function that Swift has an answer for. Waiting a millisecond here made a
  // thousand tasks take seconds. Nothing else empties an autorelease pool around
  // what runs here.
  const turn = (): void =>
    autoreleasepool(() => {
      symbols.CFRunLoopRunInMode(mode, 0, 1);
    });
  const stop = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  made = {
    turn,
    acquire: () => {
      waiting++;
      if (!handedOver) timer ??= setInterval(turn, INTERVAL_MS);
    },
    release: () => {
      if (--waiting === 0) stop();
    },
    handOver: () => {
      handedOver = true;
      stop();
    },
  };
  return made;
}
