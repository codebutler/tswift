/**
 * TypeScript functions that native code can call from any thread, and wait for.
 *
 * All of them are reached through one callback, which runs on the JavaScript
 * thread (`trampoline/cross_thread.c`): native code gives the function's id and
 * up to eight words. A function has nobody to throw to. If it does, the result
 * Swift is given is zeroed, and the error is printed and kept.
 */
import { dlopen, FFIType, JSCallback, type Pointer } from "bun:ffi";
import { nativeLibrary } from "../native-library";
import { allocateCallbackId } from "./callback-release";
import { entered } from "./entry";
import { nativeBytes } from "./native-bytes";
import { scopedPins } from "./view-pins";

export type CrossThreadCallback = (
  ...args: [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint]
) => void;

const callbacks = new Map<bigint, CrossThreadCallback>();
const errors: unknown[] = [];

const { ptr: address, u32, u64 } = FFIType;
const DISPATCH = {
  args: [u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u32, address],
  returns: FFIType.void,
} as const;
const SCHEMA = {
  xthread_set_dispatcher: { args: [address, address], returns: FFIType.void },
  xthread_run_queue: { args: [], returns: FFIType.void },
  xthread_complete: { args: [address], returns: FFIType.void },
} as const;

let connected = false;

function connect(): void {
  if (connected) return;
  connected = true;
  const { symbols } = dlopen(nativeLibrary("libtrampoline.dylib"), SCHEMA);
  // The native side keeps it for the life of the process.
  const dispatch = new JSCallback(
    (
      id: bigint,
      result: bigint,
      a0: bigint,
      a1: bigint,
      a2: bigint,
      a3: bigint,
      a4: bigint,
      a5: bigint,
      a6: bigint,
      a7: bigint,
      size: number,
      item: Pointer,
    ) => {
      entered();
      try {
        const callback = callbacks.get(id);
        if (!callback) throw new Error(`no function has id ${id}`);
        // What it builds is needed only until Swift has the result.
        scopedPins(() => callback(a0, a1, a2, a3, a4, a5, a6, a7));
      } catch (e) {
        nativeBytes(result, size).fill(0);
        errors.push(e);
        console.error("[tswift] a function Swift called threw:", e);
      } finally {
        // Whoever called is waiting for this.
        symbols.xthread_complete(item);
      }
    },
    DISPATCH,
  );
  // bun queues the call of a `threadsafe` one on its event loop, so a program
  // that runs no CoreFoundation loop is reached too.
  const wake = new JSCallback(() => symbols.xthread_run_queue(), {
    args: [],
    returns: FFIType.void,
    threadsafe: true,
  });
  if (dispatch.ptr === null || wake.ptr === null)
    throw new Error("cross-thread: JSCallback allocation failed");
  symbols.xthread_set_dispatcher(dispatch.ptr, wake.ptr);
  // After this, JavaScript can no longer run. Never on `beforeExit`: that only
  // says that the event loop is empty, and a program may go on.
  process.on("exit", () => symbols.xthread_set_dispatcher(null, null));
}

/** Let native code call `callback` through `xthread_invoke`, by the id this
 *  returns. */
export function registerCallback(callback: CrossThreadCallback): bigint {
  connect();
  const id = allocateCallbackId();
  callbacks.set(id, callback);
  return id;
}

/** Forget a function that nothing can call any more. */
export function unregisterCallback(id: bigint): void {
  callbacks.delete(id);
}

/** How many functions are registered. For tests. */
export function callbackCount(): number {
  return callbacks.size;
}

/** What functions have thrown since this was last asked. For tests. */
export function takeCallbackErrors(): readonly unknown[] {
  return errors.splice(0);
}
