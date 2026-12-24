/**
 * Calling any Swift function, and being called by Swift, by one route.
 *
 * A Swift signature lowers to a sequence of scalars; each takes the next
 * register of its class, and once those are full, the next stack slot
 * (`swift/docs/ABI/CallingConventionSummary.rst`; the registers a value
 * becomes are decided in `aggregate-abi.ts`). `Arguments` lays a call out that
 * way for `trampoline/swift_call_*.s`, and `ArgumentReader` walks the same
 * sequence when Swift calls a closure written here.
 */
import { nativeLibrary } from "../native-library";
import { dlopen, FFIType, ptr } from "bun:ffi";
import type { PassedValue } from "../codegen/hidden-arguments";
import { valueRegisters, type AggregateMember } from "./aggregate-abi";
import { nativeBytes } from "./native-bytes";
import type { SwiftRuntime } from ".";
import { VWT } from "./vwt";

const ARM64 = process.arch === "arm64";
const INTEGER_REGISTERS = ARM64 ? 8 : 6;
const FLOAT_REGISTERS = 8;
const WORD = 8;

// Offsets into `bs_call` and `bs_closure_frame` (trampoline/swift_call.h).
const CALL = {
  size: 240,
  function: 0,
  self: 8,
  indirect: 16,
  stack: 24,
  stackSize: 32,
  integers: 40,
  floats: 104,
  error: 168,
  intResults: 176,
  floatResults: 208,
};
const FRAME = {
  size: 224,
  context: 0,
  indirect: 8,
  stack: 16,
  integers: 24,
  floats: 88,
  intResults: 152,
  floatResults: 184,
  error: 216,
};

const library = dlopen(nativeLibrary("libtrampoline.dylib"), {
  bs_swift_call: { args: [FFIType.ptr], returns: FFIType.void },
});

/** Where the next stack argument goes. Apple's arm64 packs stack arguments at
 *  their natural alignment; x86_64 gives each a word. */
function stackSlot(at: number, size: number, alignment = size): { offset: number; next: number } {
  const unit = ARM64 ? alignment : WORD;
  const offset = Math.ceil(at / unit) * unit;
  return { offset, next: offset + Math.ceil(size / unit) * unit };
}

/** The lowered arguments of a call, in order. */
export class Arguments {
  private readonly words = new BigUint64Array(8);
  readonly integers = new Uint8Array(this.words.buffer);
  readonly floats = new Uint8Array(FLOAT_REGISTERS * WORD);
  private room = new Uint8Array(0);
  private integerCount = 0;
  private floatCount = 0;
  private stackEnd = 0;

  get stackSize(): number {
    return this.stackEnd;
  }

  /** What is on the stack. The memory goes on to a multiple of 16 bytes. */
  get stack(): Uint8Array {
    return this.room.subarray(0, this.stackEnd);
  }

  /** A pointer, or any other whole-word value. */
  word(value: bigint): this {
    // Storing takes the low 64 bits.
    if (this.integerCount < INTEGER_REGISTERS) this.words[this.integerCount++] = value;
    else this.push(new Uint8Array(new BigUint64Array([value]).buffer));
    return this;
  }

  /** A value passed directly: `bytes` is its memory. */
  value(bytes: Uint8Array, registers: readonly AggregateMember[]): this {
    for (const { offset, size, isFloat } of registers) {
      // The register may cover padding past the value's end.
      const end = Math.min(size, bytes.length - offset);
      if (isFloat ? this.floatCount < FLOAT_REGISTERS : this.integerCount < INTEGER_REGISTERS) {
        const bank = isFloat ? this.floats : this.integers;
        const at = (isFloat ? this.floatCount++ : this.integerCount++) * WORD;
        for (let i = 0; i < end; i++) bank[at + i] = bytes[offset + i]!;
      } else {
        const scalar = new Uint8Array(size);
        scalar.set(bytes.subarray(offset, offset + end));
        this.push(scalar);
      }
    }
    return this;
  }

  /** A C integer: whoever calls fills the register. */
  integer(value: bigint, size: number): this {
    if (this.integerCount < INTEGER_REGISTERS || size === WORD)
      return this.word(BigInt.asUintN(64, value));
    this.push(new Uint8Array(new BigInt64Array([value]).buffer, 0, size));
    return this;
  }

  /** A C struct, which goes in registers only if all of it fits. On arm64 what
   *  comes after it then finds none of that kind left either. */
  struct(bytes: Uint8Array, registers: readonly AggregateMember[], alignment: number): this {
    const floats = registers.filter((r) => r.isFloat).length;
    const integers = registers.length - floats;
    if (
      this.floatCount + floats <= FLOAT_REGISTERS &&
      this.integerCount + integers <= INTEGER_REGISTERS
    )
      return this.value(bytes, registers);
    if (ARM64 && floats > 0) this.floatCount = FLOAT_REGISTERS;
    if (ARM64 && integers > 0) this.integerCount = INTEGER_REGISTERS;
    this.push(bytes, alignment);
    return this;
  }

  /** Put a value on the stack, a scalar unless its alignment is given. */
  push(bytes: Uint8Array, alignment = bytes.length): void {
    const { offset, next } = stackSlot(this.stackEnd, bytes.length, alignment);
    if (next > this.room.length) {
      const grown = new Uint8Array(Math.ceil((next * 2) / 16) * 16);
      grown.set(this.room);
      this.room = grown;
    }
    this.room.set(bytes, offset);
    this.stackEnd = next;
  }
}

export interface CallTarget {
  readonly function: bigint;
  /** Swift's `self` or closure context register. */
  readonly self?: bigint | undefined;
  /** Storage for a result returned indirectly. */
  readonly indirect?: bigint | undefined;
}

/** What a call left in the result registers. */
export interface CallResult {
  /** `[x0…x3][d0…d3]`, as `storeRegisters` reads them. */
  readonly banks: Uint8Array;
  /** The error a throwing function threw, +1; meaningful only for those. */
  readonly error: bigint;
}

export const CALL_SIZE = CALL.size;

/** Write a call into its frame. */
export function callFrame(frame: Uint8Array, target: CallTarget, args: Arguments): void {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.length);
  view.setBigUint64(CALL.function, target.function, true);
  view.setBigUint64(CALL.self, target.self ?? 0n, true);
  view.setBigUint64(CALL.indirect, target.indirect ?? 0n, true);
  if (args.stackSize > 0) {
    view.setBigUint64(CALL.stack, BigInt(ptr(args.stack)), true);
    view.setBigUint64(CALL.stackSize, BigInt(args.stack.length), true);
  }
  frame.set(args.integers, CALL.integers);
  frame.set(args.floats, CALL.floats);
}

/** Read what a call has left in its frame. */
export function callResult(frame: Uint8Array): CallResult {
  return {
    banks: frame.slice(CALL.intResults, CALL.floatResults + 4 * WORD),
    error: new DataView(frame.buffer, frame.byteOffset, frame.length).getBigUint64(
      CALL.error,
      true,
    ),
  };
}

export function callSwift(target: CallTarget, args: Arguments): CallResult {
  const frame = new Uint8Array(CALL.size);
  callFrame(frame, target, args);
  library.symbols.bs_swift_call(ptr(frame));
  return callResult(frame);
}

/** The arguments of a Swift call into a closure, read in order. */
export class ArgumentReader {
  private readonly frame: Uint8Array;
  private readonly view: DataView;
  private integerCount = 0;
  private floatCount = 0;
  private stackEnd = 0;

  constructor(private readonly frameAddress: bigint) {
    this.frame = nativeBytes(frameAddress, FRAME.size);
    this.view = new DataView(this.frame.buffer, this.frame.byteOffset, FRAME.size);
  }

  /** The object or class that a method is called on. */
  get self(): bigint {
    return this.view.getBigUint64(FRAME.context, true);
  }

  /** The same arguments, from the first. */
  again(): ArgumentReader {
    return new ArgumentReader(this.frameAddress);
  }

  /** Leave out what is passed in these registers, or would be. */
  skip(values: readonly PassedValue[]): this {
    for (const v of values)
      this.scalar(v === "double" ? WORD : v === "float" ? 4 : v, typeof v === "string");
    return this;
  }

  /** Where Swift wants an indirect result. */
  get indirect(): bigint {
    return this.view.getBigUint64(FRAME.indirect, true);
  }

  word(): bigint {
    const bytes = this.scalar(WORD, false);
    return new DataView(bytes.buffer, bytes.byteOffset, WORD).getBigUint64(0, true);
  }

  /** Reassemble a value passed directly. */
  value(size: number, registers: readonly AggregateMember[]): Uint8Array {
    const out = new Uint8Array(size);
    for (const r of registers)
      out.set(
        this.scalar(r.size, r.isFloat)
          .subarray(0, size - r.offset),
        r.offset,
      );
    return out;
  }

  private scalar(size: number, isFloat: boolean): Uint8Array {
    if (isFloat ? this.floatCount < FLOAT_REGISTERS : this.integerCount < INTEGER_REGISTERS) {
      const at = isFloat
        ? FRAME.floats + this.floatCount++ * WORD
        : FRAME.integers + this.integerCount++ * WORD;
      return this.frame.subarray(at, at + size);
    }
    const { offset, next } = stackSlot(this.stackEnd, size);
    this.stackEnd = next;
    const stack = this.view.getBigUint64(FRAME.stack, true);
    if (stack === 0n)
      throw new Error(
        "an async closure with more arguments than there are registers cannot be written in TypeScript yet",
      );
    return nativeBytes(stack + BigInt(offset), size);
  }

  /** Throw, giving Swift the error. */
  throw(error: bigint): void {
    this.view.setBigUint64(FRAME.error, error, true);
  }

  /** Leave a directly returned value in the result registers. */
  returnValue(bytes: Uint8Array, registers: readonly AggregateMember[]): void {
    let integers = 0;
    let floats = 0;
    for (const r of registers) {
      const at = r.isFloat
        ? FRAME.floatResults + floats++ * WORD
        : FRAME.intResults + integers++ * WORD;
      this.frame.set(bytes.subarray(r.offset, r.offset + r.size), at);
    }
  }
}

/** Whether there is a register for each of these. */
export const fitRegisters = (values: readonly PassedValue[]): boolean => {
  const floats = values.filter((v) => typeof v === "string").length;
  return floats <= FLOAT_REGISTERS && values.length - floats <= INTEGER_REGISTERS;
};

/** How a value of a concrete type travels: its registers, or null when by
 *  address. Whether a type is address-only in SDK declarations is not visible
 *  here; the caller knows that from the catalog. */
export interface ValueAbi {
  readonly size: number;
  readonly registers: readonly AggregateMember[] | null;
}

const abis = new Map<bigint, ValueAbi>();

export function valueAbi(rt: SwiftRuntime, metadata: bigint): ValueAbi {
  let abi = abis.get(metadata);
  if (!abi) {
    abi = { size: VWT.of(metadata).size, registers: valueRegisters(rt, metadata) };
    abis.set(metadata, abi);
  }
  return abi;
}
