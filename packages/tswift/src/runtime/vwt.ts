/**
 * A type's value witnesses: how big its values are, and how to copy, move and
 * destroy one (include/swift/ABI/ValueWitness.def).
 */
import { CFunction, FFIType, type Pointer } from "bun:ffi";
import { entry } from "./metadata-map";
import { nativeBytes, nativeWord } from "./native-bytes";

/** The functions, by their offset in the table. */
const DESTROY = 0x08n;
const INITIALIZE_WITH_COPY = 0x10n;
const ASSIGN_WITH_COPY = 0x18n;
const INITIALIZE_WITH_TAKE = 0x20n;
const GET_ENUM_TAG_SINGLE_PAYLOAD = 0x30n;
const STORE_ENUM_TAG_SINGLE_PAYLOAD = 0x38n;
/** Only an enum's table goes on to these. */
const GET_ENUM_TAG = 0x58n;
const DESTRUCTIVE_PROJECT_ENUM_DATA = 0x60n;
const DESTRUCTIVE_INJECT_ENUM_TAG = 0x68n;
/** Size and stride, a word each, then the flags. */
const LAYOUT = { at: 0x40n, size: 24, flags: 16 } as const;

/** `ValueWitnessFlags` (include/swift/ABI/MetadataValues.h). */
const ALIGNMENT_MASK = 0xff;
const IS_NONCOPYABLE = 0x0080_0000;

const { u32, u64 } = FFIType;
const VOID = FFIType.void;

type Witness = (...args: (bigint | number)[]) => unknown;

/** bun never frees a `CFunction`, so there is one for each address. There are
 *  only as many as there are types in use. */
const witnesses = new Map<bigint, Witness>();

export class VWT {
  readonly size: number;
  readonly stride: number;
  readonly alignment: number;
  readonly isCopyable: boolean;
  readonly #table: bigint;

  private static readonly known = new Map<bigint, VWT>();

  /** A type's witnesses. Metadata is never freed, nor does its layout change. */
  static of(metadata: bigint): VWT {
    return entry(VWT.known, metadata, () => new VWT(metadata));
  }

  private constructor(metadata: bigint) {
    // The word before what a metadata pointer points to.
    this.#table = nativeWord(metadata - 8n);
    const bytes = nativeBytes(this.#table + LAYOUT.at, LAYOUT.size);
    const layout = new DataView(bytes.buffer, bytes.byteOffset, LAYOUT.size);
    this.size = Number(layout.getBigUint64(0, true));
    this.stride = Number(layout.getBigUint64(8, true));
    const flags = layout.getUint32(LAYOUT.flags, true);
    this.alignment = (flags & ALIGNMENT_MASK) + 1;
    this.isCopyable = (flags & IS_NONCOPYABLE) === 0;
  }

  #witness(offset: bigint, args: FFIType[], returns: FFIType): Witness {
    const address = nativeWord(this.#table + offset);
    let witness = witnesses.get(address);
    if (!witness) {
      const fn = CFunction({ ptr: Number(address) as Pointer, args, returns });
      witness = (...values) => fn(...values) as unknown;
      witnesses.set(address, witness);
    }
    return witness;
  }

  destroy(value: bigint, metadata: bigint): void {
    this.#witness(DESTROY, [u64, u64], VOID)(value, metadata);
  }

  /** Copy a value into memory that has none. */
  initializeWithCopy(to: bigint, from: bigint, metadata: bigint): void {
    this.#witness(INITIALIZE_WITH_COPY, [u64, u64, u64], u64)(to, from, metadata);
  }

  /** Copy a value over another, which is destroyed. */
  assignWithCopy(to: bigint, from: bigint, metadata: bigint): void {
    this.#witness(ASSIGN_WITH_COPY, [u64, u64, u64], u64)(to, from, metadata);
  }

  /** Move a value into memory that has none. `from` then has none either. */
  initializeWithTake(to: bigint, from: bigint, metadata: bigint): void {
    this.#witness(INITIALIZE_WITH_TAKE, [u64, u64, u64], u64)(to, from, metadata);
  }

  /** Which case an enum has, for one with a case that carries a value of this
   *  type and `emptyCases` that carry nothing: 0 is the one with the value. */
  getEnumTagSinglePayload(value: bigint, emptyCases: number, metadata: bigint): number {
    return this.#witness(GET_ENUM_TAG_SINGLE_PAYLOAD, [u64, u32, u64], u32)(
      value,
      emptyCases,
      metadata,
    ) as number;
  }

  /** Make such an enum of the memory at `value`, which already has the value
   *  if `whichCase` is 0. */
  storeEnumTagSinglePayload(
    value: bigint,
    whichCase: number,
    emptyCases: number,
    metadata: bigint,
  ): void {
    this.#witness(STORE_ENUM_TAG_SINGLE_PAYLOAD, [u64, u32, u32, u64], VOID)(
      value,
      whichCase,
      emptyCases,
      metadata,
    );
  }

  /** Which case a value of this enum type has. */
  getEnumTag(value: bigint, metadata: bigint): number {
    return this.#witness(GET_ENUM_TAG, [u64, u64], u32)(value, metadata) as number;
  }

  /** Make what its case carries of a value of this enum type, in its place. */
  destructiveProjectEnumData(value: bigint, metadata: bigint): void {
    this.#witness(DESTRUCTIVE_PROJECT_ENUM_DATA, [u64, u64], VOID)(value, metadata);
  }

  /** Give a value of this enum type its case. What the case carries is
   *  already there. */
  destructiveInjectEnumTag(value: bigint, tag: number, metadata: bigint): void {
    this.#witness(DESTRUCTIVE_INJECT_ENUM_TAG, [u64, u32, u64], VOID)(value, tag, metadata);
  }
}
