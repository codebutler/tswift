/**
 * Swift closure contexts: `trampoline/bs_callback_context.swift`.
 *
 * A context is a Swift object, which lives for as long as a copy of the closure
 * does. Native entry points read what is in it at fixed places, which Swift
 * does not promise, so that is checked when the library is loaded.
 */
import { dlopen, FFIType, type Pointer } from "bun:ffi";
import { nativeLibrary } from "../native-library";

const SCHEMA = {
  bs_callback_context_create: { args: [FFIType.u64], returns: FFIType.u64 },
  bs_callback_context_retain: { args: [FFIType.u64], returns: FFIType.void },
  bs_callback_context_release: { args: [FFIType.u64], returns: FFIType.void },
  bs_callback_context_set_cleanup: { args: [FFIType.ptr], returns: FFIType.void },
  bs_callback_context_layout_check: { args: [], returns: FFIType.bool },
} as const;

/** Where the words are: after the object's own two. */
const PAYLOAD = 16n;

let symbols: ReturnType<typeof dlopen<typeof SCHEMA>>["symbols"] | null = null;

function library(): NonNullable<typeof symbols> {
  if (symbols) return symbols;
  const loaded = dlopen(nativeLibrary("libtrampoline.dylib"), SCHEMA).symbols;
  if (!loaded.bs_callback_context_layout_check()) {
    throw new Error(
      "callback-context: Swift lays a context out differently from what native code reads",
    );
  }
  return (symbols = loaded);
}

export interface CallbackContext {
  /** The object: a closure's context word. */
  readonly ptr: bigint;
  /** What is reported when it is destroyed. */
  readonly id: bigint;
}

/** Make a context, as a +1 reference, with three zeroed words. */
export function createCallbackContext(id: bigint): CallbackContext {
  return { ptr: library().bs_callback_context_create(id), id };
}

export function retainCallbackContext(context: bigint): void {
  library().bs_callback_context_retain(context);
}

export function releaseCallbackContext(context: bigint): void {
  library().bs_callback_context_release(context);
}

/** The address of a context's words. */
export function callbackContextPayload(context: bigint): bigint {
  return context + PAYLOAD;
}

/** Set the C function that is given the id of each context that is destroyed,
 *  on whichever thread let go of it last. */
export function setCallbackContextCleanup(hook: Pointer | null): void {
  library().bs_callback_context_set_cleanup(hook);
}
