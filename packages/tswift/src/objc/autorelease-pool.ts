/**
 * `autoreleasepool` — the Swift/Objective-C construct of the same name.
 *
 * AppKit creates an autorelease pool per event only inside
 * `-[NSApplication run]`. tswift pumps events itself, so before this nothing
 * ever drained one: every object autoreleased during an FFI call on the main
 * thread lived for the rest of the process. The visible symptom was SwiftUI —
 * releasing an `NSHostingView` did not deallocate it, so a `SubscriptionView`
 * inside kept receiving values after the view was gone.
 *
 * `objc_autoreleasePoolPush` / `objc_autoreleasePoolPop` are the runtime entry
 * points `@autoreleasepool` compiles to (NSObject.mm). Pools nest; popping a
 * token drains everything autoreleased since its push, including inner pools
 * left unpopped, so the pop is in `finally` — a throw inside the body must not
 * strand the pool.
 */
import { dlopen, FFIType, type Pointer } from "bun:ffi";

type PoolSymbols = {
  objc_autoreleasePoolPush: () => Pointer | null;
  objc_autoreleasePoolPop: (token: Pointer | null) => void;
};

let _symbols: PoolSymbols | null = null;
function symbols(): PoolSymbols {
  if (_symbols) return _symbols;
  _symbols = dlopen("/usr/lib/libobjc.A.dylib", {
    objc_autoreleasePoolPush: { args: [], returns: FFIType.ptr },
    objc_autoreleasePoolPop: { args: [FFIType.ptr], returns: FFIType.void },
  }).symbols as unknown as PoolSymbols;
  return _symbols;
}

/** Run `body` inside an autorelease pool, drained when it returns or throws. */
export function autoreleasepool<T>(body: () => T): T {
  const s = symbols();
  const token = s.objc_autoreleasePoolPush();
  try {
    return body();
  } finally {
    s.objc_autoreleasePoolPop(token);
  }
}
