/**
 * Reading a type's fields out of its reflection metadata.
 *
 * Swift records every reflectable type's field names and mangled field types
 * in a FieldDescriptor hanging off its type context descriptor. That is the
 * only place this information exists at runtime — there is no per-field
 * accessor symbol — and it is the same structure for a struct's stored
 * properties and an enum's cases, which is why one walk serves both.
 *
 * Layout sources (swift-6.3-RELEASE):
 *   - `include/swift/ABI/Metadata.h:1328` — TargetValueMetadata:
 *     Kind(+0), Description(+8).
 *   - `include/swift/ABI/Metadata.h:4002,4017` — TargetTypeContextDescriptor:
 *     Flags(+0), Parent(+4), Name(+8), AccessFunction(+12), Fields(+16)
 *     (rel32, zero when the type is not reflectable).
 *   - `include/swift/RemoteInspection/Records.h:179-250` —
 *     TargetFieldDescriptor: MangledTypeName(rel32), Superclass(rel32),
 *     Kind(u16), FieldRecordSize(u16), NumFields(u32), then the records.
 *   - `include/swift/RemoteInspection/Records.h:85-114` — TargetFieldRecord:
 *     Flags(u32), MangledTypeName(rel32), FieldName(rel32).
 *   - `lib/Demangling/Demangler.cpp:167-177` — a symbolic mangled name runs to
 *     the first NUL, skipping 4 bytes after any byte in 0x01..0x17 and 8 after
 *     any in 0x18..0x1F.
 */
import { CString, toArrayBuffer, type Pointer } from "bun:ffi";
import type { SwiftRuntime } from ".";
import { VWT } from "./vwt";

const FIELD_DESCRIPTOR_HEADER_SIZE = 16;
/** `FieldRecordFlags` (include/swift/RemoteInspection/Records.h:28). */
const IS_INDIRECT_CASE = 0x1;

function bytesAt(addr: bigint, len: number): Uint8Array {
  return new Uint8Array(toArrayBuffer(Number(addr) as Pointer, 0, len));
}

function viewAt(addr: bigint, len: number): DataView {
  const b = bytesAt(addr, len);
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function readWord(addr: bigint): bigint {
  return viewAt(addr, 8).getBigUint64(0, true);
}

/** Length of a possibly-symbolic mangled name starting at `addr`. */
export function symbolicMangledNameLength(addr: bigint, maxLen = 4096): number {
  const buf = bytesAt(addr, maxLen);
  let i = 0;
  while (i < buf.length && buf[i] !== 0) {
    const b = buf[i];
    if (b >= 0x01 && b <= 0x17) i += 4;
    else if (b >= 0x18 && b <= 0x1f) i += 8;
    i++;
  }
  return i;
}

/** One entry of a type's FieldDescriptor: a stored property, or an enum case. */
export interface FieldRecordInfo {
  readonly index: number;
  readonly name: string | null;
  /** Address of the mangled type name; 0n when the entry has no type (an
   *  enum case with no payload). */
  readonly typeNameAddress: bigint;
  readonly hasType: boolean;
  /** Whether an enum's case carries a box, with the value in it. */
  readonly isIndirect: boolean;
}

/** The type's own context descriptor — the context mangled names in its field
 *  records resolve against. */
export interface FieldDescriptorInfo {
  readonly contextDescriptor: bigint;
  readonly records: readonly FieldRecordInfo[];
}

/** Walk a type's FieldDescriptor. Returns null when the type is not
 *  reflectable or has no descriptor. */
export function readFieldDescriptor(metadata: bigint): FieldDescriptorInfo | null {
  return metadata === 0n ? null : fieldsOf(readWord(metadata + 8n));
}

/** The same, for a type's descriptor: a generic type has one whatever it is of. */
function fieldsOf(descriptor: bigint): FieldDescriptorInfo | null {
  if (descriptor === 0n) return null;
  const fieldsRel = viewAt(descriptor, 20).getInt32(16, true);
  if (fieldsRel === 0) return null;
  const fields = descriptor + 16n + BigInt(fieldsRel);

  const header = viewAt(fields, FIELD_DESCRIPTOR_HEADER_SIZE);
  const recordSize = header.getUint16(10, true);
  const numFields = header.getUint32(12, true);
  if (recordSize === 0 || recordSize > 64) return null;

  const records: FieldRecordInfo[] = [];
  for (let i = 0; i < numFields; i++) {
    const rec = fields + BigInt(FIELD_DESCRIPTOR_HEADER_SIZE + i * recordSize);
    const rv = viewAt(rec, 12);
    const nameRel = rv.getInt32(8, true);
    const typeRel = rv.getInt32(4, true);
    records.push({
      index: i,
      name:
        nameRel === 0
          ? null
          : new CString(Number(rec + 8n + BigInt(nameRel)) as Pointer).toString(),
      typeNameAddress: typeRel === 0 ? 0n : rec + 4n + BigInt(typeRel),
      hasType: typeRel !== 0,
      isIndirect: (rv.getUint32(0, true) & IS_INDIRECT_CASE) !== 0,
    });
  }
  return { contextDescriptor: descriptor, records };
}

/** Whether an enum has a case, and whether that carries anything. */
export function enumCaseKind(descriptor: bigint, name: string): "plain" | "payload" | null {
  const found = fieldsOf(descriptor)?.records.find((r) => r.name === name);
  return found ? (found.hasType ? "payload" : "plain") : null;
}

/** An enum's case, by its name or its tag, which is its index among the records. */
export function enumCase(
  metadata: bigint,
  which: string | number,
): (FieldRecordInfo & { readonly contextDescriptor: bigint }) | null {
  const fields = readFieldDescriptor(metadata);
  const found = fields?.records.find(
    (r) => (typeof which === "string" ? r.name : r.index) === which,
  );
  return found ? { ...found, contextDescriptor: fields!.contextDescriptor } : null;
}

/** A struct's stored property: its type and its byte offset within the value. */
export interface StructMember {
  readonly metadata: bigint;
  readonly offset: number;
}

/**
 * Resolve a struct's stored properties — type metadata and byte offset for
 * each.
 *
 * Offsets come from the metadata's field-offset vector rather than being
 * recomputed: `StructDescriptor` carries `NumFields` at +0x14 and
 * `FieldOffsetVectorOffset` at +0x18 (in WORDS from the metadata's address),
 * and the vector itself is one `uint32_t` per field
 * (`swift/include/swift/ABI/Metadata.h:1367-1375, 4746-4748`). Recomputing
 * them from sizes and alignments would disagree with Swift wherever it chose
 * differently.
 *
 * `complete` is false when any field's type could not be reconstructed. A
 * caller making a lowering decision must treat that as "unknown".
 */
export function structMembers(
  rt: SwiftRuntime,
  metadata: bigint,
): { readonly complete: boolean; readonly members: readonly StructMember[] } | null {
  const fd = readFieldDescriptor(metadata);
  if (fd === null) return null;

  const desc = viewAt(fd.contextDescriptor, 0x1c);
  const numFields = desc.getUint32(0x14, true);
  const vectorWordOffset = desc.getUint32(0x18, true);
  const offsets: number[] = [];
  if (vectorWordOffset !== 0 && numFields > 0) {
    const vec = viewAt(metadata + BigInt(vectorWordOffset * 8), numFields * 4);
    for (let i = 0; i < numFields; i++) offsets.push(vec.getUint32(i * 4, true));
  }

  const members: StructMember[] = [];
  let complete = offsets.length === fd.records.length;
  for (const rec of fd.records) {
    if (!rec.hasType) {
      complete = false;
      continue;
    }
    const len = symbolicMangledNameLength(rec.typeNameAddress);
    const m = rt.typeByMangledName(rec.typeNameAddress, len, fd.contextDescriptor, metadata + 16n);
    if (m === 0n) {
      complete = false;
      continue;
    }
    const offset = offsets[rec.index];
    if (offset === undefined) {
      complete = false;
      continue;
    }
    members.push({ metadata: m, offset });
  }
  return { complete, members };
}

/**
 * The bytes of a struct that belong to none of its members and that alignment
 * does not account for. Swift lists no bit-fields and no unions of a C struct
 * (`ClangRecordLowering`, lib/IRGen/GenStruct.cpp:1490), so `Decimal` seems to
 * begin at its fifth byte.
 *
 * One that fits into the room before an aligned member cannot be told from
 * that room, and is not found.
 */
export function hiddenBytes(
  members: readonly StructMember[],
  whole: VWT,
): { readonly offset: number; readonly size: number }[] {
  const hidden: { offset: number; size: number }[] = [];
  let end = 0;
  const upTo = (offset: number, alignment: number): void => {
    if (Math.ceil(end / alignment) * alignment < offset)
      hidden.push({ offset: end, size: offset - end });
  };
  for (const { offset, metadata } of members) {
    const { size, alignment } = VWT.of(metadata);
    upTo(offset, alignment);
    end = offset + size;
  }
  upTo(whole.size, whole.alignment);
  return hidden;
}
