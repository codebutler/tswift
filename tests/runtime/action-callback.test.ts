/**
 * `createAction`: a TypeScript function as a Swift `(…) -> Void`.
 *
 * Each test calls the closure the way Swift does, with its context in the
 * context register, so a wrong argument register shows up as a wrong value.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { dlopen, FFIType } from "bun:ffi";
import {
  type Action,
  createAction,
  liveActionCount,
} from "tswift/internal/runtime/action-callback";
import {
  releaseCallbackContext,
  retainCallbackContext,
} from "tswift/internal/runtime/callback-context";
import { drainReleasedCallbacks } from "tswift/internal/runtime/callback-release";
import { Arguments, callSwift } from "tswift/internal/runtime/swift-call";

describe("an action", () => {
  const fixture = dlopen(
    new URL("../fixtures/libxthread-fixture.dylib", import.meta.url).pathname,
    {
      xthread_fixture_call_action: {
        args: [FFIType.u64, FFIType.u64, FFIType.u64],
        returns: FFIType.void,
      },
    },
  );
  afterAll(() => fixture.close());

  type Closure = ReturnType<typeof createAction>;

  /** An argument as Swift passes it: its bytes, in a register of its kind. */
  type Passed = readonly [bytes: ArrayBufferView, isFloat?: true];

  /** Call the closure as Swift would. */
  function call(closure: Closure, ...passed: Passed[]): void {
    const args = new Arguments();
    for (const [view, isFloat] of passed) {
      const bytes = new Uint8Array(view.buffer);
      args.value(bytes, [{ offset: 0, size: bytes.length, isFloat: isFloat === true }]);
    }
    callSwift({ function: closure.func, self: closure.context }, args);
  }

  function receives(types: string[], ...passed: Passed[]): unknown[] {
    let got: unknown[] = [];
    const closure = createAction(types, ((...a: unknown[]) => {
      got = a;
    }) as Action);
    call(closure, ...passed);
    releaseCallbackContext(closure.context);
    return got;
  }

  test("runs before the call returns", () => {
    let called = 0;
    const closure = createAction([], () => {
      called++;
    });
    call(closure);
    expect(called).toBe(1);
    releaseCallbackContext(closure.context);
  });

  test("delivers each argument with its Swift type", () => {
    expect(receives(["Swift.Bool"], [new Uint8Array([1])])).toEqual([true]);
    expect(receives(["Swift.Bool"], [new Uint8Array([0])])).toEqual([false]);
    expect(receives(["Swift.Int"], [new BigInt64Array([-7n])])).toEqual([-7n]);
    expect(receives(["Swift.UInt64"], [new BigUint64Array([2n ** 63n])])).toEqual([2n ** 63n]);
    expect(receives(["Swift.Int32"], [new Int32Array([-5])])).toEqual([-5]);
    expect(receives(["Swift.UInt8"], [new Uint8Array([200])])).toEqual([200]);
    expect(receives(["Swift.Double"], [new Float64Array([1.5]), true])).toEqual([1.5]);
    expect(receives(["Swift.Float"], [new Float32Array([-2.5]), true])).toEqual([-2.5]);
  });

  test("counts integer and floating-point registers separately", () => {
    expect(
      receives(
        ["CoreFoundation.CGFloat", "Swift.Int", "Swift.Double", "Swift.Bool"],
        [new Float64Array([1.25]), true],
        [new BigInt64Array([3n])],
        [new Float64Array([2.5]), true],
        [new Uint8Array([1])],
      ),
    ).toEqual([1.25, 3n, 2.5, true]);
  });

  test("refuses an argument type it cannot deliver", () => {
    expect(() => createAction(["SwiftUI.SubviewsCollection"], () => {})).toThrow(
      "SubviewsCollection",
    );
  });

  test("works for as long as Swift holds it, and no longer", () => {
    drainReleasedCallbacks();
    const baseline = liveActionCount();
    let called = 0;
    const closure = createAction([], () => {
      called++;
    });
    retainCallbackContext(closure.context); // Swift's copy
    releaseCallbackContext(closure.context);
    drainReleasedCallbacks();
    call(closure);
    expect(called).toBe(1);
    expect(liveActionCount()).toBe(baseline + 1);
    releaseCallbackContext(closure.context);
    drainReleasedCallbacks();
    expect(liveActionCount()).toBe(baseline);
  });

  test("a call from another thread runs, even if Swift lets go first", async () => {
    drainReleasedCallbacks();
    const baseline = liveActionCount();
    let received: unknown;
    const closure = createAction(["Swift.Int"], (n: bigint) => {
      received = n;
    });
    // The fixture's thread has made its call, and returned, when this does.
    fixture.symbols.xthread_fixture_call_action(closure.func, closure.context, 42n);
    expect(received).toBeUndefined();
    releaseCallbackContext(closure.context);
    drainReleasedCallbacks();
    for (let i = 0; i < 100 && received === undefined; i++) await Bun.sleep(1);
    expect(received).toBe(42n);
    drainReleasedCallbacks();
    expect(liveActionCount()).toBe(baseline);
  });

  test("a throw does not reach Swift", () => {
    const closure = createAction([], () => {
      throw new Error("not today");
    });
    expect(() => call(closure)).not.toThrow();
    releaseCallbackContext(closure.context);
  });
});
