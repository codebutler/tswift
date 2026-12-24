/**
 * How C passes values, for calls in both directions.
 *
 * arm64 as Apple has it (AAPCS64, section 6.8, with stack arguments packed at
 * their own alignment): up to four floats or doubles of one kind go in as many
 * floating-point registers; another struct of up to 16 bytes in one or two
 * integer registers, as it lies in memory; a larger one by the address of a
 * copy. x86_64 as System V has it (section 3.2.3): a struct of up to 16 bytes
 * goes by eightbytes, each in a register of its kind, and a larger one on the
 * stack. What finds too few registers left goes on the stack whole.
 */
import { ptr } from "bun:ffi";
import type { AggregateMember } from "../runtime/aggregate-abi";
import { keepAlive, nativeBytes } from "../runtime/native-bytes";
import { Arguments, callSwift, type CallResult } from "../runtime/swift-call";
import { scalarSize, type CType, type StructLayout } from "./encoding";
import { fieldNames } from "./struct-shapes";

const ARM64 = process.arch === "arm64";
const WORD = 8;
const INTEGER_REGISTERS = ARM64 ? 8 : 6;
const FLOAT_REGISTERS = 8;
/** Offsets into `bs_closure_frame` (trampoline/swift_call.h). */
const FRAME = {
  size: 224,
  indirect: 8,
  stack: 16,
  integers: 24,
  floats: 88,
  intResults: 152,
  floatResults: 184,
};

const isFloat = (type: CType): boolean => type === "float" || type === "double";
const roundUp = (n: number, to: number): number => Math.ceil(n / to) * to;

export const sizeOf = (type: CType): number =>
  typeof type === "string" ? scalarSize(type) : type.size;

/** Whether a struct is up to four floats, or doubles. */
export const isHomogeneous = ({ fields }: StructLayout): boolean =>
  fields.length <= 4 && isFloat(fields[0]!) && fields.every((f) => f === fields[0]);

/** Whether C returns a value in memory that the caller has. */
export function returnsInMemory(type: CType): boolean {
  return typeof type !== "string" && type.size > 2 * WORD && !(ARM64 && isHomogeneous(type));
}

/** For x86_64, whether each eightbyte of a struct goes in an integer register:
 *  one that has anything but floats does. */
function eightbytes({ fields, offsets, size }: StructLayout): boolean[] {
  const integer = Array.from({ length: Math.ceil(size / WORD) }, () => false);
  for (const [i, field] of fields.entries())
    if (!isFloat(field)) integer[Math.floor(offsets[i]! / WORD)] = true;
  return integer;
}

function readScalar(view: DataView, type: string, at: number): number | bigint | boolean {
  switch (type) {
    case "bool":
      return view.getUint8(at) !== 0;
    case "int8":
      return view.getInt8(at);
    case "uint8":
      return view.getUint8(at);
    case "int16":
      return view.getInt16(at, true);
    case "uint16":
      return view.getUint16(at, true);
    case "int32":
      return view.getInt32(at, true);
    case "uint32":
      return view.getUint32(at, true);
    case "float":
      return view.getFloat32(at, true);
    case "double":
      return view.getFloat64(at, true);
    case "int64":
      return view.getBigInt64(at, true);
    default:
      return view.getBigUint64(at, true);
  }
}

function writeScalar(view: DataView, type: string, at: number, value: unknown): void {
  const n = value as number | bigint;
  switch (type) {
    case "bool":
      view.setUint8(at, value ? 1 : 0);
      return;
    case "int8":
    case "uint8":
      view.setInt8(at, Number(n));
      return;
    case "int16":
    case "uint16":
      view.setInt16(at, Number(n), true);
      return;
    case "int32":
    case "uint32":
      view.setInt32(at, Number(n), true);
      return;
    case "float":
      view.setFloat32(at, Number(n), true);
      return;
    case "double":
      view.setFloat64(at, Number(n), true);
      return;
    default:
      view.setBigInt64(at, BigInt(n), true);
  }
}

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** What TypeScript has for a value in memory: an object with a struct's fields,
 *  or the field if there is only one. */
export function fromBytes(type: CType, bytes: Uint8Array): unknown {
  const view = viewOf(bytes);
  if (typeof type === "string") return readScalar(view, type, 0);
  if (type.fields.length === 1) return readScalar(view, type.fields[0]!, 0);
  const names = fieldNames(type);
  return Object.fromEntries(
    type.fields.map((field, i) => [names[i]!, readScalar(view, field, type.offsets[i]!)]),
  );
}

/** A value's memory. A struct is an object with its fields, or a list of them. */
export function toBytes(type: CType, value: unknown): Uint8Array {
  const bytes = new Uint8Array(sizeOf(type));
  const view = viewOf(bytes);
  if (typeof type === "string") {
    writeScalar(view, type, 0, value);
    return bytes;
  }
  const names = fieldNames(type);
  for (const [i, field] of type.fields.entries()) {
    const given: unknown = Array.isArray(value)
      ? value[i]
      : typeof value === "object" && value !== null
        ? Reflect.get(value, names[i]!)
        : type.fields.length === 1
          ? value
          : undefined;
    if (given === undefined)
      throw new TypeError(`${type.name} needs ${names.join(", ")}, and has no ${names[i]!}`);
    writeScalar(view, field, type.offsets[i]!, given);
  }
  return bytes;
}

/** The registers of a struct that is not passed in memory. */
function registersOf(type: StructLayout): AggregateMember[] {
  if (ARM64 && isHomogeneous(type))
    return type.offsets.map((offset) => ({
      offset,
      size: type.size / type.fields.length,
      isFloat: true,
    }));
  const integer = ARM64
    ? Array.from({ length: Math.ceil(type.size / WORD) }, () => true)
    : eightbytes(type);
  return integer.map((isInteger, i) => ({ offset: i * WORD, size: WORD, isFloat: !isInteger }));
}

/** The arguments of a call to C. */
export class OutgoingCall {
  readonly args = new Arguments();
  /** What is passed by address, which has to be there until the call returns. */
  readonly copies: Uint8Array[] = [];

  add(type: CType, value: unknown): void {
    if (typeof type === "string") {
      if (isFloat(type))
        this.args.value(toBytes(type, value), [
          { offset: 0, size: scalarSize(type), isFloat: true },
        ]);
      else this.args.integer(BigInt(value as number | bigint | boolean), scalarSize(type));
      return;
    }
    const bytes = toBytes(type, value);
    if (ARM64 ? type.size <= 2 * WORD || isHomogeneous(type) : type.size <= 2 * WORD) {
      this.args.struct(
        bytes,
        registersOf(type),
        ARM64 && isHomogeneous(type) ? type.alignment : WORD,
      );
    } else if (ARM64) {
      this.copies.push(bytes);
      this.args.word(BigInt(ptr(bytes)));
    } else {
      this.args.push(bytes, WORD);
    }
  }
}

/** The memory of a result that C left in registers. */
export function fromRegisters(type: CType, { banks }: CallResult): Uint8Array {
  const FLOATS = 4 * WORD;
  if (typeof type === "string") return isFloat(type) ? banks.subarray(FLOATS) : banks;
  const bytes = new Uint8Array(roundUp(type.size, WORD));
  let integers = 0;
  let floats = 0;
  for (const { offset, size, isFloat: float } of registersOf(type)) {
    const at = float ? FLOATS + floats++ * WORD : integers++ * WORD;
    bytes.set(banks.subarray(at, at + size), offset);
  }
  return bytes;
}

/** Call the C function at `address`. `leading` are the pointers it takes before
 *  `args`. The result is its memory. */
export function callC(
  address: bigint,
  leading: readonly bigint[],
  types: readonly CType[],
  result: CType,
  args: readonly unknown[],
): Uint8Array {
  const call = new OutgoingCall();
  const memory = returnsInMemory(result) ? new Uint8Array(sizeOf(result)) : null;
  const indirect = memory === null ? 0n : BigInt(ptr(memory));
  // Intel has the address of a result in memory before everything else.
  if (memory !== null && !ARM64) call.args.word(indirect);
  for (const word of leading) call.args.word(word);
  for (const [i, type] of types.entries()) call.add(type, args[i]);
  const registers = callSwift({ function: address, indirect }, call.args);
  keepAlive(call.copies);
  return memory ?? fromRegisters(result, registers);
}

/** A call from C, from the registers that `bs_block_entry` saved. */
export class IncomingCall {
  readonly #frame: Uint8Array;
  readonly #view: DataView;
  #integers = 0;
  #floats = 0;
  #stack = 0;

  constructor(address: bigint) {
    this.#frame = nativeBytes(address, FRAME.size);
    this.#view = viewOf(this.#frame);
  }

  /** The memory of the next argument. */
  next(type: CType): Uint8Array {
    if (typeof type === "string") return this.#scalar(sizeOf(type), isFloat(type));
    return ARM64 ? this.#structArm64(type) : this.#structX64(type);
  }

  #scalar(size: number, float: boolean): Uint8Array {
    if (float ? this.#floats < FLOAT_REGISTERS : this.#integers < INTEGER_REGISTERS) {
      const at = float
        ? FRAME.floats + this.#floats++ * WORD
        : FRAME.integers + this.#integers++ * WORD;
      return this.#frame.subarray(at, at + size);
    }
    return this.#onStack(size, ARM64 ? size : WORD);
  }

  #onStack(size: number, alignment: number): Uint8Array {
    const at = roundUp(this.#stack, alignment);
    this.#stack = at + roundUp(size, alignment);
    return nativeBytes(this.#view.getBigUint64(FRAME.stack, true) + BigInt(at), size);
  }

  #structArm64(type: StructLayout): Uint8Array {
    if (isHomogeneous(type)) {
      const count = type.fields.length;
      const size = type.size / count;
      if (this.#floats + count > FLOAT_REGISTERS) {
        this.#floats = FLOAT_REGISTERS;
        return this.#onStack(type.size, size);
      }
      const out = new Uint8Array(type.size);
      for (let i = 0; i < count; i++) out.set(this.#scalar(size, true), i * size);
      return out;
    }
    if (type.size > 2 * WORD)
      return nativeBytes(viewOf(this.#scalar(WORD, false)).getBigUint64(0, true), type.size);
    const words = Math.ceil(type.size / WORD);
    if (this.#integers + words > INTEGER_REGISTERS) {
      this.#integers = INTEGER_REGISTERS;
      return this.#onStack(type.size, WORD);
    }
    const at = FRAME.integers + this.#integers * WORD;
    this.#integers += words;
    return this.#frame.subarray(at, at + type.size);
  }

  #structX64(type: StructLayout): Uint8Array {
    if (type.size > 2 * WORD) return this.#onStack(type.size, WORD);
    const integer = eightbytes(type);
    const integers = integer.filter(Boolean).length;
    if (
      this.#integers + integers > INTEGER_REGISTERS ||
      this.#floats + integer.length - integers > FLOAT_REGISTERS
    )
      return this.#onStack(type.size, WORD);
    const out = new Uint8Array(integer.length * WORD);
    for (const [i, isInteger] of integer.entries())
      out.set(this.#scalar(WORD, !isInteger), i * WORD);
    return out.subarray(0, type.size);
  }

  /** Leave the result where C looks for it. */
  give(type: CType, bytes: Uint8Array): void {
    if (type === "void") return;
    if (typeof type === "string") {
      if (isFloat(type)) this.#frame.set(bytes, FRAME.floatResults);
      // Whoever reads a small one can count on the rest of its register.
      else
        this.#view.setBigInt64(
          FRAME.intResults,
          BigInt.asIntN(64, BigInt(readScalar(viewOf(bytes), type, 0))),
          true,
        );
      return;
    }
    if (returnsInMemory(type)) {
      const address = this.#view.getBigUint64(FRAME.indirect, true);
      nativeBytes(address, type.size).set(bytes);
      if (!ARM64) this.#view.setBigUint64(FRAME.intResults, address, true);
      return;
    }
    let integers = 0;
    let floats = 0;
    for (const { offset, size, isFloat: float } of registersOf(type)) {
      this.#frame.set(
        bytes.subarray(offset, offset + size),
        float ? FRAME.floatResults + floats++ * WORD : FRAME.intResults + integers++ * WORD,
      );
    }
  }
}
