/**
 * Swift's `async` in both directions, for any signature.
 *
 * `callSwiftAsync` runs an async function as a Swift task and gives a Promise
 * of its results. `createAsyncClosure` makes a Swift async closure of a
 * TypeScript function: the Swift task waits until the function's Promise has
 * settled. The native side is `trampoline/swift_async.c`; how a signature
 * becomes registers is `swift-call.ts`'s, as for every other call.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { dlopen, FFIType, JSCallback, ptr, type Pointer } from "bun:ffi";
import { nativeLibrary } from "../native-library";
import { callbackContextPayload } from "./callback-context";
import { allocateCallbackId, createReleasingCallbackContext } from "./callback-release";
import { DlsymHelper } from "./dlsym-helper";
import { entered } from "./entry";
import { mainQueue } from "./main-queue";
import { nativeWord, nativeWords } from "./native-bytes";
import {
  ArgumentReader,
  type Arguments,
  CALL_SIZE,
  callFrame,
  type CallResult,
  type CallTarget,
  callResult,
  callSwift,
} from "./swift-call";

// Offsets into `async_call` and `async_closure` (trampoline/swift_async.c).
const THROWS = CALL_SIZE + 8;
const PENDING_SIZE = CALL_SIZE + 24;
const CLOSURE_FRAME = 16n;
const CALLED_ID = 240n;
/** The closure's id follows the actor it is isolated to, which a caller of an
 *  `@isolated(any)` closure reads first (`emitExtractFunctionIsolation`,
 *  lib/IRGen/GenFunc.cpp:923). None: TypeScript has a thread of its own. */
const CLOSURE_ID = 2;

type Body = (call: ArgumentReader) => Promise<void>;

interface Pending {
  readonly frame: Uint8Array;
  /** The frame has only the address of its stack arguments. */
  readonly args: Arguments;
  readonly resolve: (result: CallResult) => void;
  /** The closure whose task it runs in, if not one of its own. */
  readonly within: ClosureTask | null;
}

/** The Swift task that runs an async closure written in TypeScript. It is
 *  suspended while TypeScript runs, and what TypeScript calls is run in it, one
 *  call at a time, as Swift's tasks do. */
class ClosureTask {
  /** The task is suspended and the closure has not ended. */
  free = true;
  /** Called once an async function that runs in it has returned. */
  #waiting: (() => void) | null = null;

  constructor(private readonly address: bigint) {}

  call(frame: Uint8Array): void {
    this.free = false;
    library().bs_async_closure_call(this.address, ptr(frame));
    this.free = true;
  }

  start(frame: Uint8Array): void {
    this.free = false;
    library().bs_async_closure_start(this.address, ptr(frame));
  }

  returned(): void {
    this.free = true;
    this.#waiting?.();
  }

  /** The closure's result is in its frame. A call that was not waited for has
   *  to return first, as with Swift's `async let`. */
  async finish(): Promise<void> {
    if (!this.free)
      await new Promise<void>((resolve) => {
        this.#waiting = resolve;
      });
    this.free = false;
    library().bs_async_closure_finish(this.address);
  }
}

/** The task that the TypeScript code now running belongs to, also after an
 *  `await`. */
const tasks = new AsyncLocalStorage<ClosureTask>();
/** How many closures are running: nothing is looked up while there is none. */
let running = 0;

/** The task to make a call in, or null: there is none, or it is busy. */
function currentTask(): ClosureTask | null {
  const task = running > 0 ? tasks.getStore() : undefined;
  return task?.free ? task : null;
}

const pending = new Map<bigint, Pending>();
const bodies = new Map<bigint, Body>();

function done(address: bigint): void {
  const call = pending.get(address);
  if (!call) return;
  pending.delete(address);
  mainQueue().release();
  call.within?.returned();
  call.resolve(callResult(call.frame));
}

function called(address: bigint): void {
  const body = bodies.get(nativeWord(address + CALLED_ID));
  const task = new ClosureTask(address);
  running++;
  void tasks.run(task, async () => {
    try {
      await body?.(new ArgumentReader(address + CLOSURE_FRAME));
    } catch (e) {
      // `body` gives Swift what it can take, so this is not for Swift.
      console.error("[tswift] an async closure threw:", e);
    }
    await task.finish();
    running--;
  });
}

const SCHEMA = {
  bs_async_call: { args: [FFIType.ptr], returns: FFIType.void },
  bs_async_closure_call: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.void },
  bs_async_closure_start: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.void },
  bs_async_closure_finish: { args: [FFIType.u64], returns: FFIType.void },
  bs_async_method_make: { args: [FFIType.u64], returns: FFIType.u64 },
  bs_async_set_dispatch: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
} as const;

let symbols: ReturnType<typeof dlopen<typeof SCHEMA>>["symbols"] | null = null;
let closureFunction = 0n;

function library(): NonNullable<typeof symbols> {
  if (symbols) return symbols;
  const path = nativeLibrary("libtrampoline.dylib");
  symbols = dlopen(path, SCHEMA).symbols;
  const dl = new DlsymHelper();
  closureFunction = dl.resolveOrThrow(dl.open(path), "bs_async_closure");
  const callback = (run: (address: bigint) => void, threadsafe: boolean): Pointer => {
    // The native side keeps it for the life of the process.
    const made = new JSCallback(
      (address: bigint) => {
        entered();
        run(address);
      },
      { args: [FFIType.u64], returns: FFIType.void, threadsafe },
    );
    if (made.ptr === null) throw new Error("swift-async: JSCallback allocation failed");
    return made.ptr;
  };
  symbols.bs_async_set_dispatch(
    callback(done, true),
    callback(called, false),
    callback(called, true),
  );
  process.on("exit", () => symbols?.bs_async_set_dispatch(null, null, null));
  return symbols;
}

/** Whether the async closure now running waits for an async function in its
 *  task, so that a call would be made outside of it. */
export function isTaskBusy(): boolean {
  return running > 0 && tasks.getStore()?.free === false;
}

/** Call a Swift function, in the task of the async closure that calls it. */
export function callSwiftInTask(target: CallTarget, args: Arguments): CallResult {
  const task = currentTask();
  if (!task) return callSwift(target, args);
  const frame = new Uint8Array(CALL_SIZE);
  callFrame(frame, target, args);
  task.call(frame);
  return callResult(frame);
}

/** Call an async function: `function` is its `AsyncFunctionPointer`. Whatever
 *  the arguments refer to has to stay in place until the Promise settles. */
export function callSwiftAsync(
  target: Omit<CallTarget, "indirect">,
  args: Arguments,
  throws: boolean,
): Promise<CallResult> {
  const frame = new Uint8Array(new ArrayBuffer(PENDING_SIZE));
  callFrame(frame, target, args);
  new DataView(frame.buffer).setBigUint64(THROWS, throws ? 1n : 0n, true);
  const within = currentTask();
  return new Promise((resolve) => {
    pending.set(BigInt(ptr(frame)), { frame, args, resolve, within });
    mainQueue().acquire();
    if (within) within.start(frame);
    else library().bs_async_call(ptr(frame));
  });
}

/** What a class has to point to for an async method that runs `body`. Classes
 *  are never freed, and so neither is this. */
export function createAsyncMethod(body: Body): bigint {
  const id = allocateCallbackId();
  bodies.set(id, body);
  const code = library().bs_async_method_make(id) as bigint;
  if (code === 0n) throw new Error("there is no memory for the code of a method");
  return code;
}

/** A Swift async closure that runs `body`, which reads its arguments and
 *  leaves its result as one from `createSwiftClosure` does. */
export function createAsyncClosure(body: Body): {
  readonly functionPointer: bigint;
  readonly context: bigint;
} {
  library();
  const context = createReleasingCallbackContext(() => {
    bodies.delete(context.id);
  });
  bodies.set(context.id, body);
  nativeWords(callbackContextPayload(context.ptr), CLOSURE_ID + 1).set([0n, 0n, context.id]);
  return { functionPointer: closureFunction, context: context.ptr };
}
