import type { StructLayout } from "./encoding";

/**
 * Single source of truth for ObjC struct → JS field-name mapping.
 *
 * Both the generator (`src/objc/class-file.ts`) and the
 * runtime struct-return decoder (`src/objc/runtime.ts`) consult
 * this table so a generated interface like `{ x: number; y: number }`
 * matches the JS object the runtime actually delivers at call time.
 *
 * Anything not listed here falls through to positional `field0 / field1 / ...`.
 */
const STRUCT_RETURN_FIELD_NAMES: Record<string, string[]> = {
  CGRect: ["x", "y", "width", "height"],
  NSRect: ["x", "y", "width", "height"],
  CGPoint: ["x", "y"],
  NSPoint: ["x", "y"],
  CGSize: ["width", "height"],
  NSSize: ["width", "height"],
  CGVector: ["dx", "dy"],
  _NSRange: ["location", "length"],
  CLLocationCoordinate2D: ["lat", "lon"],
};

export const fieldNames = ({ name, fields }: StructLayout): string[] =>
  fields.map((_, i) => STRUCT_RETURN_FIELD_NAMES[name]?.[i] ?? `field${i}`);
