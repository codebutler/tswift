/** TypeScript calling Objective-C methods that take and give structs. The
 *  methods are C functions (`tests/fixtures/objc-callback-fixture.c`). */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { expect, test } from "bun:test";
import { NSMutableIndexSet } from "tswift/objc/Foundation/NSMutableIndexSet";
import { NSString } from "tswift/objc/Foundation/NSString";
import { objc } from "tswift/objc";

const { u64, bool } = FFIType;
const { symbols: dl } = dlopen("libdl.dylib", {
  dlopen: { args: [FFIType.cstring, FFIType.i32], returns: u64 },
  dlsym: { args: [u64, FFIType.cstring], returns: u64 },
});
const { symbols: runtime } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_allocateClassPair: { args: [u64, FFIType.cstring, u64], returns: u64 },
  objc_registerClassPair: { args: [u64], returns: FFIType.void },
  class_addMethod: { args: [u64, u64, u64, FFIType.ptr], returns: bool },
});
const cstr = (text: string): Buffer => Buffer.from(`${text}\0`);
const fixture = dl.dlopen(
  cstr(new URL("../fixtures/libobjc-callback-fixture.dylib", import.meta.url).pathname),
  2,
) as bigint;

const FOUR = "{four=dddd}",
  FLOATS = "{three=fff}",
  MIXED = "{mixed=qd}",
  LARGE = "{large=qqq}",
  SMALL = "{small=Cis}",
  NESTED = "{nested={?=ic}c}";
const cls = runtime.objc_allocateClassPair(objc.cls("NSObject"), cstr("BSStructs"), 0n) as bigint;
const add = (selector: string, name: string, encoding: string): void => {
  const text = cstr(encoding);
  runtime.class_addMethod(
    cls,
    objc.sel(selector),
    dl.dlsym(fixture, cstr(name)) as bigint,
    ptr(text),
  );
};
add(
  "a:b:c:d:e:f:g:h:i:j:k:l:m:n:o:",
  "method_takes",
  `i@:c${MIXED}${FOUR}${LARGE}${FLOATS}${SMALL}${NESTED}q${FOUR}${MIXED}cs${FLOATS}fd`,
);
for (const [name, encoding] of Object.entries({
  four_doubles: FOUR,
  three_floats: FLOATS,
  mixed: MIXED,
  small: SMALL,
  large: LARGE,
}))
  add(`give${name.replaceAll("_", "")}:`, `method_${name}`, `${encoding}@:q`);
runtime.objc_registerClassPair(cls);
const object = objc.BSStructs.alloc()
  .init();

test("a method is given structs of every kind, in registers and on the stack", () => {
  expect(
    object.a_b_c_d_e_f_g_h_i_j_k_l_m_n_o(
      -5,
      [-7n, 0.25],
      { field0: 1, field1: 2, field2: 3, field3: 4 },
      [1n, -2n, 3n],
      [0.5, 1.5, 2.5],
      [200, -70000, -300],
      [9, -9, 8],
      11n,
      [5, 6, 7, 8],
      { field0: 12n, field1: 12.5 },
      -1,
      -2,
      [3.5, 4.5, 5.5],
      6.5,
      7.5,
    ) as unknown,
  ).toBe(0);
});

test("a method whose encoding does not say how something is passed is refused", () => {
  add("matrix", "method_large", "{?=[4]}@:");
  add("vector:", "method_large", "v@:");
  expect(() => object.matrix()).toThrow(
    "-[BSStructs matrix] has a type whose encoding does not say how it is passed",
  );
  expect(() => object.vector(1n)).toThrow("has an argument that the encoding leaves out");
});

test("a method gives one of every kind", () => {
  expect(object.givefourdoubles(3n) as unknown).toEqual({
    field0: 3,
    field1: 4,
    field2: 5,
    field3: 6,
  });
  expect(object.givethreefloats(3n) as unknown).toEqual({ field0: 3, field1: 4, field2: 5 });
  expect(object.givemixed(3n) as unknown).toEqual({ field0: 3n, field1: 3.5 });
  expect(object.givesmall(3n) as unknown).toEqual({ field0: 3, field1: -3, field2: 4 });
  expect(object.givelarge(3n) as unknown).toEqual({ field0: 3n, field1: -3n, field2: 4n });
});

test("Foundation takes and gives a range, as a list or by its fields", () => {
  const text = NSString.stringWithUTF8String("a range of text")!;
  expect(text.substringWithRange([2n, 5n]).UTF8String).toBe("range");
  expect(text.substringWithRange(text.rangeOfString("text")).UTF8String).toBe("text");
  const indexes = NSMutableIndexSet.alloc()
    .init();
  indexes.addIndexesInRange({ location: 3n, length: 4n });
  expect(indexes.count).toBe(4n);
  expect(() => text.substringWithRange({ location: 1n } as never)).toThrow("has no length");
});
