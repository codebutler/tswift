/**
 * Which registers a value travels in, decided from its layout.
 *
 * Swift splits a value into its scalars, member by member, and each goes in the
 * next register of its own class: `{n: Int, d: Double}` is `(x0, d0)`
 * (`swift-source/docs/ABI/CallingConventionSummary.rst`).
 *
 * Integers are not one register each. Neighbours that share an eight-byte word
 * share a register, so `{Int32, Int32, Double}` is `(x0, d0)`, and one wider
 * than a word is split at word boundaries, so an `Int?` is `(i64, i8)`. This is
 * `SwiftAggLowering::finish` (clang `lib/CodeGen/SwiftCallingConv.cpp`), checked
 * against functions the compiler made in `tests/fixtures/test-types.swift`.
 *
 * What needs more than four registers goes by address. Registers, not words:
 * five `Float`s are twenty bytes and still go by address.
 */
import { hiddenBytes, structMembers } from "./field-reflection";
import { nativeWord, nativeWords } from "./native-bytes";
import { VWT } from "./vwt";
import type { SwiftRuntime } from ".";
import { swiftTypeName } from "./type-name";

const METADATA_KIND_STRUCT = 0x200;
const METADATA_KIND_TUPLE = 0x301;

/** The most registers an aggregate may occupy before it goes by pointer
 *  (clang `SwiftABIInfo::shouldPassIndirectly`). */
const MAX_DIRECT_REGISTERS = 4;
const WORD = 8;

/** One register's worth of an aggregate, and where it lives in the value. */
export interface AggregateMember {
  readonly offset: number;
  /** Bytes of the value this register carries — 1, 2, 4 or 8. */
  readonly size: number;
  readonly isFloat: boolean;
}

/** A scalar inside an aggregate, before registers are assigned. Same shape as
 *  a register, but an integer leaf's `size` may be anything. */
type Leaf = AggregateMember;

function metadataKind(metadata: bigint): number {
  return Number(nativeWord(metadata) & 0xffffffffn);
}

/** The size of a `Float` or `Double`, and null for any other type. They are
 *  structs around a builtin, which no reflection says anything about. */
function floatSize(rt: SwiftRuntime, metadata: bigint): number | null {
  let size = floatSizes.get(metadata);
  if (size === undefined) {
    const name = swiftTypeName(rt, metadata, true);
    size = name === "Swift.Double" ? WORD : name === "Swift.Float" ? 4 : null;
    floatSizes.set(metadata, size);
  }
  return size;
}

const floatSizes = new Map<bigint, number | null>();

/**
 * Flatten an aggregate into its LEAF scalars.
 *
 * A `CGRect` holds a `CGPoint` and a `CGSize`, whose members are `CGFloat`s,
 * and each of those is a struct around one `Double`.
 *
 * Returns null if any level's layout could not be read, or if the nesting is
 * deeper than `depthBudget` — a depth limit rather than a visited-set because
 * a struct cannot contain itself by value, so the only way to exceed it is a
 * type more deeply nested than anything an ABI passes in registers.
 */
function flattenLeaves(
  rt: SwiftRuntime,
  metadata: bigint,
  baseOffset: number,
  depthBudget: number,
  out: Leaf[],
): boolean {
  if (depthBudget < 0) return false;
  const float = floatSize(rt, metadata);
  if (float !== null) {
    out.push({ offset: baseOffset, size: float, isFloat: true });
    return true;
  }
  const kind = metadataKind(metadata);
  if (kind === METADATA_KIND_TUPLE) {
    return tupleElements(metadata).every((e) =>
      flattenLeaves(rt, e.metadata, baseOffset + e.offset, depthBudget - 1, out),
    );
  }
  if (kind !== METADATA_KIND_STRUCT) {
    // A non-struct leaf — an integer, a pointer, an enum. Integer class; how
    // many registers it needs, and whether it shares one, follows from its
    // extent (see `assignRegisters`).
    const size = VWT.of(metadata).size;
    if (size > 0) out.push({ offset: baseOffset, size, isFloat: false });
    return true;
  }
  const sm = structMembers(rt, metadata);
  if (sm === null || !sm.complete) return false;
  // An empty struct occupies no registers. Swift passes nothing for it.
  for (const m of sm.members) {
    if (!flattenLeaves(rt, m.metadata, baseOffset + m.offset, depthBudget - 1, out)) return false;
  }
  // What Swift does not show of a C struct is whole numbers to it
  // (`addOpaqueBitField`, lib/IRGen/GenStruct.cpp:1601).
  const hidden = hiddenBytes(sm.members, VWT.of(metadata));
  if (hidden.length === 0) return true;
  out.push(...hidden.map((h) => ({ offset: baseOffset + h.offset, size: h.size, isFloat: false })));
  out.sort((a, b) => a.offset - b.offset);
  return true;
}

/** A tuple's elements, from its own metadata: `{ kind, count, labels,
 *  (type, offset)… }` (`TargetTupleTypeMetadata`, swift/ABI/Metadata.h). */
export function tupleElements(
  metadata: bigint,
): readonly { readonly metadata: bigint; readonly offset: number }[] {
  const count = Number(nativeWords(metadata, 2)[1]);
  const words = nativeWords(metadata, 3 + count * 2);
  return Array.from({ length: count }, (_, i) => ({
    metadata: words[3 + i * 2],
    offset: Number(words[4 + i * 2]),
  }));
}

/** The smallest naturally-aligned unit, up to a word, containing
 *  `[begin, end)`. That unit, not the bytes in use, is what the register
 *  holds. Both ends are known to lie in one word. */
function alignedUnit(begin: number, end: number): { offset: number; size: number } {
  for (let size = 1; ; size *= 2) {
    const offset = begin - (begin % size);
    if (end <= offset + size) return { offset, size };
  }
}

/** Assign leaves to registers. A float leaf takes one of its own; a run of
 *  integer leaves is cut at word boundaries and each word takes one. */
function assignRegisters(leaves: readonly Leaf[]): AggregateMember[] {
  const out: AggregateMember[] = [];
  let run: { begin: number; end: number } | null = null;
  const flush = (): void => {
    if (run === null) return;
    out.push({ ...alignedUnit(run.begin, run.end), isFloat: false });
    run = null;
  };
  for (const leaf of leaves) {
    if (leaf.isFloat) {
      flush();
      out.push(leaf);
      continue;
    }
    const leafEnd = leaf.offset + leaf.size;
    for (let at = leaf.offset; at < leafEnd;) {
      const word = Math.floor(at / WORD);
      const end = Math.min(leafEnd, (word + 1) * WORD);
      if (run !== null && Math.floor(run.begin / WORD) === word) {
        run.end = end;
      } else {
        flush();
        run = { begin: at, end };
      }
      at = end;
    }
  }
  flush();
  return out;
}

/**
 * The registers a loadable value of any type occupies, or null when it takes
 * more than fit and goes by address.
 *
 * An enum is one integer leaf whatever its payload: Swift explodes it to
 * payload words and a tag (`EnumPayload`, lib/IRGen/GenEnum.cpp), so
 * `Double?` is `(i64, i8)` and never touches a float register.
 */
export function valueRegisters(
  rt: SwiftRuntime,
  metadata: bigint,
): readonly AggregateMember[] | null {
  const leaves: Leaf[] = [];
  if (!flattenLeaves(rt, metadata, 0, 8, leaves)) {
    throw new Error("valueRegisters: the type's layout is not readable from its metadata");
  }
  const registers = assignRegisters(leaves);
  return registers.length > MAX_DIRECT_REGISTERS ? null : registers;
}

/**
 * Write a returned aggregate into `dest` from a `[x0..x3][d0..d3]` capture.
 *
 * Each member consumes the next register of ITS class and lands at its own
 * offset. Registers are copied as bytes: a single occupies the LOW 32 bits of
 * its SIMD register, and reading that register as a double and narrowing turns
 * 0.25 into a denormal that rounds to 0.
 */
export function storeRegisters(
  banks: Uint8Array,
  members: readonly AggregateMember[],
  dest: Uint8Array,
): void {
  let intSlot = 0;
  let floatSlot = 0;
  for (const m of members) {
    const from = m.isFloat ? 32 + floatSlot++ * WORD : intSlot++ * WORD;
    const size = Math.min(m.size, dest.length - m.offset);
    dest.set(banks.subarray(from, from + size), m.offset);
  }
}
