import type { NSNumber } from "tswift/objc/Foundation/NSNumber";
import { describe, expect, test } from "bun:test";
import { createBlockForMethod, createTypedBlock } from "tswift/internal/objc/block";
import { objcMsgSafe } from "tswift/internal/objc/runtime";
import { dlopen, FFIType } from "bun:ffi";

const dl = dlopen("libdl.dylib", {
  dlopen: { args: [FFIType.cstring, FFIType.i32], returns: FFIType.u64 },
});
dl.symbols.dlopen(Buffer.from("/System/Library/Frameworks/Foundation.framework/Foundation\0"), 2);

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
});
const cls = (n: string): bigint => libobjc.symbols.objc_getClass(Buffer.from(n + "\0")) as bigint;

function numberArray(values: number[]): bigint {
  const arr = objcMsgSafe(objcMsgSafe(cls("NSMutableArray"), "alloc"), "init");
  for (const v of values) {
    const n = objcMsgSafe(cls("NSNumber"), "numberWithInteger:", [BigInt(v)]);
    objcMsgSafe(arr, "addObject:", [n]);
  }
  return arr;
}

describe("typed blocks driven by SDK declarations", () => {
  test("-[NSArray enumerateObjectsUsingBlock:] invokes the JS block per element", () => {
    const seen: Array<{ value: bigint; idx: bigint }> = [];
    const block = createBlockForMethod(
      { owner: "NSArray", selector: "enumerateObjectsUsingBlock:" },
      (obj, idx) => {
        seen.push({
          value: (obj as NSNumber).integerValue,
          idx: idx as bigint,
        });
      },
    );
    // The signature came from the header, not from the caller.
    expect(block.source).toBe("sdk-declaration");
    expect(block.signature.params.map((p) => p.kind)).toEqual(["object", "int", "pointer"]);

    objcMsgSafe(numberArray([11, 22, 33]), "enumerateObjectsUsingBlock:", [block.ptr]);

    expect(seen.map((s) => Number(s.idx))).toEqual([0, 1, 2]);
    expect(seen.map((s) => Number(s.value))).toEqual([11, 22, 33]);
    block.destroy();
  });

  test("a BOOL-returning predicate block round-trips its result back into Foundation", () => {
    const block = createBlockForMethod(
      { owner: "NSArray", selector: "indexOfObjectPassingTest:" },
      (obj) => Number((obj as NSNumber).integerValue) === 22,
    );
    expect(block.source).toBe("sdk-declaration");
    expect(block.signature.returns).toEqual({ kind: "bool" });

    const idx = objcMsgSafe(numberArray([11, 22, 33]), "indexOfObjectPassingTest:", [block.ptr]);
    expect(Number(idx)).toBe(1);
    block.destroy();
  });

  test("a block whose type has a name, NSComparator, sorts", () => {
    const block = createBlockForMethod(
      { owner: "NSArray", selector: "sortedArrayUsingComparator:" },
      (a, b) => (b as NSNumber).compare(a as NSNumber),
    );
    const sorted = objcMsgSafe(numberArray([22, 33, 11]), "sortedArrayUsingComparator:", [
      block.ptr,
    ]);
    expect(
      [0n, 1n, 2n].map((i) =>
        Number(objcMsgSafe(objcMsgSafe(sorted, "objectAtIndex:", [i]), "integerValue")),
      ),
    ).toEqual([33, 22, 11]);
    block.destroy();
  });

  test("an unresolvable block signature throws naming the missing precedence level", () => {
    expect(() => createBlockForMethod({ owner: "NSArray", selector: "ac_map:" }, () => {})).toThrow(
      /no-signature-available|no SDK declaration/,
    );
  });

  test("an explicit descriptor builds a block for a method the SDK does not declare", () => {
    const b = createTypedBlock(
      {
        returns: { kind: "int", bits: 64, signed: true },
        params: [{ kind: "int", bits: 64, signed: true }],
      },
      (n) => (n as bigint) * 2n,
    );
    expect(b.ptr).not.toBe(0n);
    b.destroy();
  });
});

describe("the runtime Proxy delivers block arguments", () => {
  test("a JS function passed to a block parameter receives the callee's arguments", async () => {
    const { objc } = await import("tswift/objc");
    objc.import("Foundation");
    const arr = objc.NSArray.arrayWithArray(
      objc.NSArray.arrayWithObject(objc.NSNumber.numberWithInteger(7)),
    ) as { _ptr: bigint } | null;
    expect(arr).not.toBeNull();

    const seen: bigint[] = [];
    // This path once built a `void (^)(void)`, so `obj` and `idx` were
    // whatever happened to be in the argument registers.
    (
      arr as unknown as { enumerateObjectsUsingBlock: (f: (o: bigint, i: bigint) => void) => void }
    ).enumerateObjectsUsingBlock((_o, i) => {
      seen.push(i);
    });
    expect(seen).toEqual([0n]);
  });
});
