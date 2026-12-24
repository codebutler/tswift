/**
 * Blocks: TypeScript functions that Objective-C calls, as a block or as the
 * method that a block makes (`trampoline/objc_callback.c`), and functions that
 * call the blocks Objective-C gives.
 *
 * TypeScript's functions run on the JavaScript thread, whoever calls, and the
 * caller waits. An object or a block that one is given has a reference of its
 * own, so it can be kept, and used when the caller is long gone.
 */
import { CString, dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { nativeLibrary } from "../native-library";
import { onNativeRelease } from "../runtime/callback-release";
import { keepAlive, nativeWord } from "../runtime/native-bytes";
import { registerCallback, unregisterCallback } from "../runtime/cross-thread";
import { callC, fromBytes, IncomingCall, returnsInMemory, sizeOf, toBytes } from "./c-abi";
import type { CType } from "./encoding";
import { blockOf, objectPointer, wrapInstance } from "./runtime";

const { u64, u32 } = FFIType;
const { symbols: native } = dlopen(nativeLibrary("libtrampoline.dylib"), {
  bs_block_create: { args: [u64, u32, u32, u32], returns: u64 },
  bs_block_release: { args: [u64], returns: FFIType.void },
});
const { symbols: objc } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_retain: { args: [u64], returns: u64 },
  imp_implementationWithBlock: { args: [u64], returns: u64 },
});

const { symbols: blocks } = dlopen("/usr/lib/libSystem.B.dylib", {
  _Block_copy: { args: [u64], returns: u64 },
});

/** A block whose type is known. C has only its address, which is what a `block`
 *  is that nothing says more of. */
export interface BlockType {
  readonly block: CallbackType;
}
export type PassedType = CType | BlockType;

export interface CallbackType {
  readonly args: readonly PassedType[];
  readonly result: PassedType;
  /** Whoever calls owns an object that it gives, as with `copy`. */
  readonly givesAway?: boolean;
}

export type Callback = (...args: unknown[]) => unknown;

const isObject = (type: PassedType): boolean => type === "object" || type === "class";
const isBlock = (type: PassedType): type is BlockType =>
  typeof type !== "string" && "block" in type;
const inC = (type: PassedType): CType => (isBlock(type) ? "block" : type);

/** What TypeScript has for a value of Objective-C's. */
function received(type: PassedType, bytes: Uint8Array): unknown {
  const value = fromBytes(inC(type), bytes);
  if (isBlock(type)) return blockFunction(type.block, value as bigint);
  if (type === "cstring")
    return value === 0n ? null : new CString(Number(value) as Pointer).toString();
  return isObject(type) ? wrapInstance(value as bigint, false) : value;
}

/** Where `invoke` is in a block (Block-ABI-Apple.rst, in Clang's docs). */
const INVOKE = 16n;

/** The function that calls a block, and keeps it, or null for nil. `owned` if
 *  the caller has a reference to give. */
export function blockFunction(type: CallbackType, address: bigint, owned = false): Callback | null {
  if (address === 0n) return null;
  // One on its caller's stack moves; a reference would not keep it.
  const block = wrapInstance(owned ? address : (blocks._Block_copy(address) as bigint), true)!;
  const { args, result } = type;
  const types = args.map(inC);
  const fn = (...given: unknown[]): unknown => {
    if (given.length !== args.length)
      throw new TypeError(
        `the block takes ${args.length} argument${args.length === 1 ? "" : "s"}, and was given ${given.length}`,
      );
    const held: Held = { texts: [], blocks: [] };
    try {
      const bytes = callC(
        nativeWord(block._ptr + INVOKE),
        [block._ptr],
        types,
        inC(result),
        args.map((arg, i) => passed(arg, given[i], held)),
      );
      return result === "void" ? undefined : received(result, bytes);
    } finally {
      keepAlive([block, held.texts, given]);
      // Whoever keeps a block copies it.
      for (const made of held.blocks) native.bs_block_release(made);
    }
  };
  return Object.defineProperty(fn, "_ptr", { value: block._ptr });
}

/** What has to be there until a call has returned. */
interface Held {
  readonly texts: Buffer[];
  readonly blocks: bigint[];
}

/** What C is given for a value of TypeScript's. */
function passed(type: PassedType, value: unknown, held: Held): unknown {
  if (isBlock(type)) {
    const block = blockPointer(type.block, value);
    if (block.made) held.blocks.push(block.address);
    return block.address;
  }
  if (isObject(type)) return typeof value === "bigint" ? value : objectPointer(value);
  if (type === "cstring" && typeof value === "string") {
    const text = Buffer.from(`${value}\0`);
    held.texts.push(text);
    return BigInt(ptr(text));
  }
  return value ?? 0n;
}

/** The block for a function, one of ours if it is `made`: then the caller owns
 *  a reference. */
function blockPointer(
  type: CallbackType,
  value: unknown,
): { readonly address: bigint; readonly made: boolean } {
  if (typeof value !== "function")
    return { address: typeof value === "bigint" ? value : objectPointer(value), made: false };
  const address = blockOf(value);
  return address === null
    ? { address: createCallbackBlock(type, value as Callback), made: true }
    : { address, made: false };
}

/** `leading` is how many of C's arguments come before `type`'s. */
function createBlock(type: CallbackType, leading: number, fn: Callback): bigint {
  const { args, result } = type;
  const types = args.map(inC);
  const answer = inC(result);
  const inMemory = returnsInMemory(answer);
  // Intel puts the address of a result in memory before everything else.
  const skipped = inMemory && process.arch !== "arm64" ? leading + 1 : leading;
  const id = registerCallback((frame) => {
    const call = new IncomingCall(frame);
    for (let i = 0; i < skipped; i++) call.next("pointer");
    const value = fn(...args.map((arg, i) => received(arg, call.next(types[i]!))));
    if (result === "void") return;
    // The caller's reference, which `bs_block_dispatch` hands over.
    call.give(
      answer,
      toBytes(
        answer,
        isBlock(result)
          ? handedOver(result.block, value)
          : isObject(result)
            ? objc.objc_retain(objectPointer(value))
            : value,
      ),
    );
    keepAlive(value);
  });
  onNativeRelease(() => unregisterCallback(id), id);
  return native.bs_block_create(
    id,
    inMemory ? sizeOf(answer) : 0,
    inMemory ? 1 : 0,
    (isObject(result) || isBlock(result)) && !type.givesAway ? 1 : 0,
  ) as bigint;
}

/** The block for a function, with a reference for whoever is given it. */
function handedOver(type: CallbackType, value: unknown): bigint {
  const { address, made } = blockPointer(type, value);
  return made ? address : (blocks._Block_copy(address) as bigint);
}

/** A block that calls `fn`. The caller owns a reference, and `fn` is let go
 *  when the last one is. */
export const createCallbackBlock = (type: CallbackType, fn: Callback): bigint =>
  createBlock(type, 1, fn);

export function releaseBlock(block: bigint): void {
  native.bs_block_release(block);
}

/** The implementation of a method, for `class_addMethod`. It is never let go,
 *  as classes are not. `takesSelf` if the object is the first of its arguments. */
export function createImplementation(type: CallbackType, fn: Callback, takesSelf = false): bigint {
  // The block is given itself and the object, and not the selector.
  const block = createBlock(type, takesSelf ? 1 : 2, fn);
  const implementation = objc.imp_implementationWithBlock(block) as bigint;
  native.bs_block_release(block);
  return implementation;
}
