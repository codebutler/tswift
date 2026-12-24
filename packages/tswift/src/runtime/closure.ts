/** Swift closures of any type whose body is a TypeScript function. */
import { nativeLibrary } from "../native-library";
import { callbackContextPayload, releaseCallbackContext } from "./callback-context";
import { createReleasingCallbackContext } from "./callback-release";
import { registerCallback, unregisterCallback } from "./cross-thread";
import type { SwiftRuntime } from ".";
import { nativeWords } from "./native-bytes";
import { ArgumentReader } from "./swift-call";

export interface TypeScriptClosure {
  readonly functionPointer: bigint;
  /** The context, a +1 reference that `release` gives up. */
  readonly context: bigint;
  release(): void;
}

/** What Swift calls, for every closure. */
let entryPoint: bigint | null = null;

/**
 * Make a Swift closure that runs `body` synchronously, on the JavaScript
 * thread, whichever thread calls it. `body` reads its arguments and leaves its
 * result through the reader, by the closure's type. `resultSize` is that of a
 * result returned indirectly, zeroed if `body` throws.
 */
export function createSwiftClosure(
  rt: SwiftRuntime,
  body: (call: ArgumentReader) => void,
  resultSize = 0,
): TypeScriptClosure {
  const id = registerCallback((frame) => body(new ArgumentReader(frame)));
  const context = createReleasingCallbackContext(() => unregisterCallback(id), id).ptr;
  // What `bs_closure_dispatch` reads: the result's size, then the id.
  nativeWords(callbackContextPayload(context), 2).set([BigInt(resultSize), id]);
  return {
    functionPointer: (entryPoint ??= rt.dl.resolveOrThrow(
      rt.dl.open(nativeLibrary("libtrampoline.dylib")),
      "bs_closure_entry",
    )),
    context,
    release: () => releaseCallbackContext(context),
  };
}
