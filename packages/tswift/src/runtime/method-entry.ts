/** Methods of Swift classes whose body is a TypeScript function. What a class
 *  points to is `trampoline/method_entry.c`'s. Classes are never freed, and so
 *  neither are these. */
import { dlopen, FFIType } from "bun:ffi";
import { nativeLibrary } from "../native-library";
import { registerCallback, unregisterCallback } from "./cross-thread";
import type { LentLayout } from "./lent-value";
import { nativeWords } from "./native-bytes";
import { ArgumentReader } from "./swift-call";

const { u32, u64 } = FFIType;
const SCHEMA = { bs_method_make: { args: [u64, u64, u32], returns: u64 } } as const;

let make: ((id: bigint, size: bigint, lends: number) => bigint) | null = null;

function entryFor(id: bigint, size: number, lends: number): bigint {
  if (make === null) {
    const { symbols } = dlopen(nativeLibrary("libtrampoline.dylib"), SCHEMA);
    make = (...args) => symbols.bs_method_make(...args) as bigint;
  }
  const code = make(id, BigInt(size), lends);
  if (code === 0n) throw new Error("there is no memory for the code of a method");
  return code;
}

/** The code of a method that runs `body`, as `createSwiftClosure` has it. */
export function createMethod(body: (call: ArgumentReader) => void, resultSize: number): bigint {
  return entryFor(
    registerCallback((frame) => body(new ArgumentReader(frame))),
    resultSize,
    0,
  );
}

/** What a coroutine lends: the value at `address`, until `end` is called. */
export interface Lending {
  readonly address: bigint;
  /** Whether whoever borrowed it threw. */
  readonly end: (failed: boolean) => void;
}

/** The code of a coroutine that lends what `begin` gives it, `_read` and
 *  `_modify`, which can say that it failed too. `size`: the most that is behind an address in its results. */
export function createLendingMethod(
  begin: (call: ArgumentReader) => {
    readonly lending: Lending;
    readonly layout: LentLayout;
    readonly error?: unknown;
  },
  layout: LentLayout | null,
  size: number,
): bigint {
  const id = registerCallback((frame) => {
    const call = new ArgumentReader(frame);
    // Four words that are the coroutine's while it lasts.
    const buffer = call.word();
    const { lending, layout: lent, ...failed } = begin(call);
    const image = lent.write(lending.address);
    const end = registerCallback((failed) => {
      unregisterCallback(end);
      void image;
      lending.end((failed & 1n) === 1n);
    });
    nativeWords(buffer, 1)[0] = end;
    call.returnValue(image.bytes, lent.registers);
    // It has nobody to throw to: this prints it.
    if ("error" in failed) throw failed.error;
  });
  return entryFor(id, size, 1 | (layout?.addresses ?? 0));
}
