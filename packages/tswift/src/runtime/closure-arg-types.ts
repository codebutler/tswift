/**
 * The arguments a Swift closure can be given as `action-callback.ts` has them:
 * each in one register, and copied into it.
 *
 * Swift may call such a closure on another thread, and then TypeScript runs
 * after the call has returned. An argument that is an address, as `inout T` and
 * a borrowed array are, would be gone by then, so those are not here, and the
 * closures that have them are called synchronously (`runtime/closure.ts`).
 */
import { FFIType } from "bun:ffi";

const SCALARS: ReadonlyMap<string, FFIType> = new Map([
  ["Swift.Bool", FFIType.bool],
  ["Swift.Int", FFIType.i64],
  ["Swift.Int64", FFIType.i64],
  ["Swift.Int32", FFIType.i32],
  ["Swift.Int16", FFIType.i16],
  ["Swift.Int8", FFIType.i8],
  ["Swift.UInt", FFIType.u64],
  ["Swift.UInt64", FFIType.u64],
  ["Swift.UInt32", FFIType.u32],
  ["Swift.UInt16", FFIType.u16],
  ["Swift.UInt8", FFIType.u8],
  ["Swift.Double", FFIType.f64],
  ["Swift.Float", FFIType.f32],
  // Two modules declare it, for the same type.
  ["CoreFoundation.CGFloat", FFIType.f64],
  ["CoreGraphics.CGFloat", FFIType.f64],
]);

/** How a type is passed, or null if it is not one of these. */
export function swiftScalarToFFIType(type: string): FFIType | null {
  return SCALARS.get(type) ?? null;
}

export function isSupportedClosureArgType(type: string): boolean {
  return SCALARS.has(type);
}
