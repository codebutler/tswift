/** Functions that Swift calls from any thread, and waits for. The threads are
 *  the fixture's (`xthread-fixture.c`). */
import { describe, expect, spyOn, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { runMainLoopUntilIdle } from "tswift/internal/application";
import {
  callbackCount,
  registerCallback,
  takeCallbackErrors,
  unregisterCallback,
} from "tswift/internal/runtime/cross-thread";
import { nativeWords } from "tswift/internal/runtime/native-bytes";

const { symbols: native } = dlopen(
  new URL("../../packages/tswift/src/trampoline/libtrampoline.dylib", import.meta.url).pathname,
  {
    xthread_invoke: {
      args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u32],
      returns: FFIType.void,
    },
  },
);
const { symbols: threads } = dlopen(
  new URL("../fixtures/libxthread-fixture.dylib", import.meta.url).pathname,
  {
    xthread_fixture_spawn: {
      args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u32],
      returns: FFIType.ptr,
    },
    xthread_fixture_done: { args: [FFIType.ptr], returns: FFIType.bool },
    xthread_fixture_free: { args: [FFIType.ptr], returns: FFIType.void },
  },
);

const ARGUMENTS = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 2n ** 64n - 1n];
const words = new BigUint64Array(ARGUMENTS);

function callHere(id: bigint, result: BigUint64Array): void {
  native.xthread_invoke(id, BigInt(ptr(result)), ptr(words), result.byteLength);
}

/** Call from `count` other threads at once, each with a word for its result. */
async function callElsewhere(id: bigint, count: number): Promise<bigint[]> {
  const results = new BigUint64Array(count).fill(9n);
  const calls = Array.from(results, (_, i) =>
    threads.xthread_fixture_spawn(id, BigInt(ptr(results)) + BigInt(i * 8), ptr(words), 8)!,
  );
  for (let i = 0; i < 1_000 && !calls.every((c) => threads.xthread_fixture_done(c)); i++) {
    runMainLoopUntilIdle(10);
    await Bun.sleep(1);
  }
  expect(calls.every((c) => threads.xthread_fixture_done(c))).toBe(true);
  for (const call of calls) threads.xthread_fixture_free(call);
  return [...results];
}

describe("a function called across threads", () => {
  test("is given eight words, and its result is there when the call returns", async () => {
    const seen: bigint[][] = [];
    const result = new BigUint64Array(1);
    let address = BigInt(ptr(result));
    const id = registerCallback((...args) => {
      seen.push(args);
      if (address) nativeWords(address, 1)[0] = 7n;
    });
    callHere(id, result);
    expect([...result]).toEqual([7n]);
    address = 0n;
    await callElsewhere(id, 1);
    expect(seen).toEqual([ARGUMENTS, ARGUMENTS]);
    unregisterCallback(id);
  });

  test("from many threads at once", async () => {
    let calls = 0;
    const id = registerCallback(() => {
      calls++;
    });
    await callElsewhere(id, 50);
    expect(calls).toBe(50);
    unregisterCallback(id);
  });

  test("that throws leaves a zeroed result, and the caller goes on", async () => {
    const printed = spyOn(console, "error").mockImplementation(() => {});
    takeCallbackErrors();
    const id = registerCallback(() => {
      throw new Error("callback exploded");
    });
    const result = new BigUint64Array([7n, 8n]);
    callHere(id, result);
    expect([...result]).toEqual([0n, 0n]);
    expect(await callElsewhere(id, 1)).toEqual([0n]);
    expect(takeCallbackErrors().map((e) => (e as Error).message)).toEqual([
      "callback exploded",
      "callback exploded",
    ]);
    expect(printed).toHaveBeenCalledTimes(2);
    printed.mockRestore();
    unregisterCallback(id);
  });

  test("that is no longer registered is an error, not a crash", () => {
    const printed = spyOn(console, "error").mockImplementation(() => {});
    const before = callbackCount();
    const id = registerCallback(() => {});
    expect(callbackCount()).toBe(before + 1);
    unregisterCallback(id);
    expect(callbackCount()).toBe(before);
    const result = new BigUint64Array([7n]);
    callHere(id, result);
    expect([...result]).toEqual([0n]);
    expect(String(takeCallbackErrors()[0])).toContain("no function has id");
    printed.mockRestore();
  });

  // `beforeExit` only says that the event loop is empty, and a program may go
  // on. Functions stopped working then, for the rest of the process.
  test("works until the program ends, and is not called after that", async () => {
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        "-e",
        `
        const { dlopen, ptr } = await import("bun:ffi");
        const { registerCallback } = await import("./packages/tswift/src/runtime/cross-thread.ts");
        const { symbols } = dlopen("./packages/tswift/src/trampoline/libtrampoline.dylib", {
          xthread_invoke: { args: ["u64", "u64", "ptr", "u32"], returns: "void" },
        });
        const words = new BigUint64Array(8);
        const id = registerCallback(() => console.log("called"));
        const call = (when) => {
          const result = new BigUint64Array([7n]);
          symbols.xthread_invoke(id, BigInt(ptr(result)), ptr(words), 8);
          console.log(when, String(result[0]));
        };
        process.emit("beforeExit", 0);
        await Bun.sleep(5);
        call("running");
        process.on("exit", () => call("ending"));
      `,
      ],
      cwd: new URL("../..", import.meta.url).pathname,
      stdout: "pipe",
    });
    expect(await new Response(child.stdout).text()).toBe("called\nrunning 7\nending 0\n");
    expect(await child.exited).toBe(0);
  });
});
