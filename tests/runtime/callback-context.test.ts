/** The context of a Swift closure written here, which Swift keeps for as long
 *  as it has a copy of the closure. */
import { afterAll, describe, expect, test } from "bun:test";
import {
  callbackContextPayload,
  createCallbackContext,
  releaseCallbackContext,
  retainCallbackContext,
} from "tswift/internal/runtime/callback-context";
import {
  createReleasingCallbackContext,
  drainReleasedCallbacks,
  releasingCallbackLiveCount,
} from "tswift/internal/runtime/callback-release";
import { nativeWords } from "tswift/internal/runtime/native-bytes";

describe("a closure's context", () => {
  afterAll(() => {
    drainReleasedCallbacks();
  });

  test("has three words, zero at first", () => {
    const { ptr } = createCallbackContext(0n);
    const words = nativeWords(callbackContextPayload(ptr), 3);
    expect([...words]).toEqual([0n, 0n, 0n]);
    words.set([1n, 2n, 3n]);
    expect([...nativeWords(callbackContextPayload(ptr), 3)]).toEqual([1n, 2n, 3n]);
    releaseCallbackContext(ptr);
  });

  test("reports that it is gone, once, when the last reference is", () => {
    let gone = 0;
    const { ptr } = createReleasingCallbackContext(() => {
      gone++;
    });
    retainCallbackContext(ptr);
    releaseCallbackContext(ptr);
    drainReleasedCallbacks();
    expect(gone).toBe(0);
    releaseCallbackContext(ptr);
    expect(gone).toBe(0); // Not from inside the release, which any thread can do.
    drainReleasedCallbacks();
    drainReleasedCallbacks();
    expect(gone).toBe(1);
  });

  test("none is forgotten", () => {
    drainReleasedCallbacks();
    const before = releasingCallbackLiveCount();
    let gone = 0;
    for (let i = 0; i < 1_000; i++)
      releaseCallbackContext(
        createReleasingCallbackContext(() => {
          gone++;
        }).ptr,
      );
    drainReleasedCallbacks();
    expect([gone, releasingCallbackLiveCount()]).toEqual([1_000, before]);
  });
});
