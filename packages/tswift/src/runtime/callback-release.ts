/**
 * Run a release action on the JavaScript thread once Swift has destroyed a
 * closure context.
 *
 * Native code reaches JavaScript through closure contexts, and whatever a
 * context points at — a handler in a table, a `JSCallback` — must stay valid
 * while native code can still use the context. The context itself says when
 * that ends: it is an ARC-managed Swift object (`bs_callback_context.swift`)
 * whose `deinit` fires a C hook with its id once the last reference,
 * including any in-flight invocation's, is gone. That can happen on a SwiftUI
 * worker thread, so the hook (`callback_release_queue.c`) only queues the id;
 * `drainReleasedCallbacks` runs on the JavaScript thread and performs the
 * release actions queued so far. Making anything that needs releasing drains
 * first, so a program that keeps making closures keeps letting old ones go.
 */
import { nativeLibrary } from "../native-library";
import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import {
  createCallbackContext,
  setCallbackContextCleanup,
  type CallbackContext,
} from "./callback-context";
import { DlsymHelper } from "./dlsym-helper";

const SCHEMA = {
  bs_callback_release_drain: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.u64 },
} as const;

let _lib: ReturnType<typeof dlopen<typeof SCHEMA>> | null = null;
const pending = new Map<bigint, () => void>();
// Id 0 is reserved: contexts with nothing to release carry it. Every other id
// in the process comes from here — cross-thread callback ids included — because
// a destroyed context reports its id to ONE queue, and two allocators could
// hand the same id to contexts with different release actions.
let nextId = 1n;

/** A process-unique callback id, never 0 and never reused. */
export function allocateCallbackId(): bigint {
  return nextId++;
}

function lib(): ReturnType<typeof dlopen<typeof SCHEMA>> {
  if (_lib === null) {
    const path = nativeLibrary("libtrampoline.dylib");
    _lib = dlopen(path, SCHEMA);
    const dl = new DlsymHelper();
    const hook = dl.resolveOrThrow(dl.open(path), "bs_callback_release_enqueue");
    setCallbackContextCleanup(Number(hook) as Pointer);
  }
  return _lib;
}

/**
 * A closure context whose destruction runs `onRelease` (on the next drain).
 * The context is a +1 reference, like `createCallbackContext`'s; give it to
 * Swift, which releases it when the closure value goes away. `id` is the
 * context's identity for as long as it lives — unlike its address, which the
 * allocator may reuse before the release is drained.
 */
export function createReleasingCallbackContext(
  onRelease: () => void,
  id: bigint = allocateCallbackId(),
): CallbackContext {
  drainReleasedCallbacks();
  const context = createCallbackContext(id);
  pending.set(id, onRelease);
  return context;
}

/**
 * An id for a native object that will report it to `releaseHook()` when
 * destroyed; `action` runs on the next drain after that.
 */
export function onNativeRelease(action: () => void, id: bigint = allocateCallbackId()): bigint {
  drainReleasedCallbacks();
  pending.set(id, action);
  return id;
}

/** Address of the C function that queues a destroyed object's id. */
export function releaseHook(): bigint {
  lib();
  const dl = new DlsymHelper();
  const path = nativeLibrary("libtrampoline.dylib");
  return dl.resolveOrThrow(dl.open(path), "bs_callback_release_enqueue");
}

/** Run the release action of every context Swift has destroyed. Returns how many. */
export function drainReleasedCallbacks(): number {
  const l = lib();
  let released = 0;
  const ids = new BigUint64Array(256);
  for (;;) {
    const n = Number(l.symbols.bs_callback_release_drain(ptr(ids), BigInt(ids.length)));
    for (let i = 0; i < n; i++) {
      const action = pending.get(ids[i]!);
      if (action === undefined) continue;
      pending.delete(ids[i]!);
      action();
      released++;
    }
    if (n < ids.length) return released;
  }
}

/** How many contexts are still awaiting release. For tests. */
export function releasingCallbackLiveCount(): number {
  return pending.size;
}
