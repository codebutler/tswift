/**
 * Calling arbitrary Swift signatures, and being called by them. The fixture's
 * functions put arguments in every register class and on the stack.
 */
import { describe, expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createSwiftClosure } from "tswift/internal/runtime/closure";
import {
  demangleTrees,
  functionFromTree,
  type FunctionSymbol,
} from "tswift/internal/codegen/symbol-catalog";
import { nominalName } from "tswift/internal/codegen/swift-type";
import { storeRegisters } from "tswift/internal/runtime/aggregate-abi";
import { nativeBytes } from "tswift/internal/runtime/native-bytes";
import { callSwiftAsync } from "tswift/internal/runtime/swift-async";
import {
  Arguments,
  callSwift,
  valueAbi,
  type ArgumentReader,
  type CallResult,
} from "tswift/internal/runtime/swift-call";
import { createSwiftString, readSwiftString } from "tswift/internal/runtime/swift-string";
import { SwiftRuntime } from "tswift/internal/runtime/index";
import { VWT } from "tswift/internal/runtime/vwt";
import { swift } from "tswift/internal/swiftui/swift";

const isMac = process.platform === "darwin";
const path = join(import.meta.dir, "../fixtures/libtest-swift-call.dylib");

describe.if(isMac)("a Swift call from TypeScript", () => {
  const rt = new SwiftRuntime();
  const library = rt.dl.open(path);
  const symbols = spawnSync("nm", ["-gjU", path], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((s) => s.startsWith("_$s"))
    .map((s) => s.slice(1));
  const functions = new Map<string, FunctionSymbol>();
  const accessors = new Map<string, bigint>();
  demangleTrees(symbols).forEach((tree, i) => {
    const fn = functionFromTree(symbols[i]!, tree);
    if (fn) functions.set(fn.name, fn);
    const [accessor] = tree.children;
    if (accessor?.kind === "TypeMetadataAccessFunction") {
      const name = nominalName(accessor.children[0]!.children[0]!)
        .split(".")
        .pop()!;
      accessors.set(name, rt.dl.resolveOrThrow(library, symbols[i]!));
    }
  });
  const address = (name: string): bigint =>
    rt.dl.resolveOrThrow(library, functions.get(name)!.symbol);

  const standard = (name: string): bigint => swift.types.nominal(`Swift.${name}`, []);
  const own = (name: string): bigint => rt.callAccessor(accessors.get(name)!);
  const optionalOf = (metadata: bigint): bigint =>
    swift.types.nominal("Swift.Optional", [metadata]);
  const T = {
    Int: standard("Int"),
    Int8: standard("Int8"),
    Int32: standard("Int32"),
    Bool: standard("Bool"),
    Double: standard("Double"),
    Float: standard("Float"),
    String: standard("String"),
    Point: own("Point"),
    Mixed: own("Mixed"),
    Large: own("Large"),
  };

  /** A value's memory: numbers at the given offsets. */
  const memory = (type: bigint, write: (view: DataView) => void): Uint8Array => {
    const bytes = new Uint8Array(VWT.of(type).stride);
    write(new DataView(bytes.buffer));
    return bytes;
  };
  const scalar = (type: bigint, value: number): Uint8Array =>
    memory(type, (v) => {
      if (type === T.Double) v.setFloat64(0, value, true);
      else if (type === T.Float) v.setFloat32(0, value, true);
      else if (type === T.Int) v.setBigInt64(0, BigInt(value), true);
      else if (type === T.Int32) v.setInt32(0, value, true);
      else v.setInt8(0, value);
    });
  const pass = (args: Arguments, type: bigint, bytes: Uint8Array): void => {
    const abi = valueAbi(rt, type);
    if (abi.registers) args.value(bytes, abi.registers);
    else args.word(BigInt(ptr(bytes)));
  };
  const optional = (args: Arguments, type: bigint, value: number | null): void => {
    const full = optionalOf(type);
    const bytes = new Uint8Array(VWT.of(full).stride);
    if (value !== null) bytes.set(scalar(type, value));
    VWT.of(type)
      .storeEnumTagSinglePayload(BigInt(ptr(bytes)), value === null ? 1 : 0, 1, type);
    pass(args, full, bytes);
  };
  const result = (type: bigint, banks: Uint8Array): DataView => {
    const out = new Uint8Array(VWT.of(type).stride);
    storeRegisters(banks, valueAbi(rt, type).registers!, out);
    return new DataView(out.buffer);
  };

  test("optionals spill to the stack at their own sizes", () => {
    const args = new Arguments();
    optional(args, T.Double, 1.5);
    optional(args, T.Double, null);
    optional(args, T.Int32, -3);
    optional(args, T.Double, 2.5);
    pass(args, T.Bool, scalar(T.Bool, 1));
    pass(args, T.Int8, scalar(T.Int8, -8));
    optional(args, T.Double, null);
    pass(args, T.Int32, scalar(T.Int32, 77));
    optional(args, T.Int, 99);
    const { banks } = callSwift({ function: address("spill") }, args);
    expect(readSwiftString(BigInt(ptr(banks)))).toBe(
      "Optional(1.5) nil Optional(-3) Optional(2.5) true -8 nil 77 Optional(99)",
    );
  });

  test("doubles and floats fill the float registers, then the stack", () => {
    const args = new Arguments();
    pass(args, T.Double, scalar(T.Double, 1));
    pass(args, T.Float, scalar(T.Float, 2));
    pass(
      args,
      T.Point,
      memory(T.Point, (v) => {
        v.setFloat64(0, 3, true);
        v.setFloat64(8, 4, true);
      }),
    );
    for (const n of [5, 6, 7, 8]) pass(args, T.Double, scalar(T.Double, n));
    pass(args, T.Float, scalar(T.Float, 10));
    pass(args, T.Double, scalar(T.Double, 12));
    const { banks } = callSwift({ function: address("floats") }, args);
    expect(result(T.Double, banks).getFloat64(0, true)).toBe(1 + 20 + 300 + 4000 + 26 + 5 + 3);
  });

  test("structs go by member, or by address when too large", () => {
    const args = new Arguments();
    pass(
      args,
      T.Mixed,
      memory(T.Mixed, (v) => {
        v.setBigInt64(0, 1n, true);
        v.setFloat64(8, 2.5, true);
        v.setInt8(16, 3);
      }),
    );
    const large = memory(T.Large, (v) => {
      for (let i = 0; i < 5; i++) v.setBigInt64(i * 8, BigInt(i * 10), true);
    });
    pass(args, T.Large, large);
    const { banks } = callSwift({ function: address("mixed") }, args);
    const mixed = result(T.Mixed, banks);
    expect([mixed.getBigInt64(0, true), mixed.getFloat64(8, true), mixed.getInt8(16)]).toEqual([
      41n,
      5,
      4,
    ]);

    const self = callSwift(
      { function: address("plus"), self: BigInt(ptr(large)) },
      new Arguments().word(5n),
    );
    expect(result(T.Int, self.banks).getBigInt64(0, true)).toBe(105n);
  });

  test("a large result is written where asked", () => {
    const out = new BigInt64Array(5);
    callSwift({ function: address("large"), indirect: BigInt(ptr(out)) }, new Arguments().word(7n));
    expect([...out]).toEqual([7n, 8n, 9n, 10n, 11n]);
  });

  test("a thrown error is reported", () => {
    const fine = callSwift({ function: address("fails") }, new Arguments().word(0n));
    expect([fine.error, result(T.Int, fine.banks).getBigInt64(0, true)]).toEqual([0n, 7n]);
    expect(callSwift({ function: address("fails") }, new Arguments().word(3n)).error).not.toBe(0n);
  });

  // The callee takes them off the stack, so it has to be exactly what was put there.
  test("an async function takes arguments on the stack", async () => {
    const text = createSwiftString("a string long enough for the heap");
    const call = (k: number): Promise<CallResult> => {
      const args = new Arguments();
      for (let n = 1; n <= 8; n++) args.word(BigInt(n));
      pass(args, T.Int8, scalar(T.Int8, -9));
      args.word(10n);
      pass(args, T.Int8, scalar(T.Int8, k));
      pass(args, T.String, text);
      return callSwiftAsync(
        { function: rt.dl.resolveOrThrow(library, `${functions.get("spillAsync")!.symbol}Tu`) },
        args,
        true,
      );
    };
    for (let round = 0; round < 20; round++) {
      const results = await Promise.all([1, 2, 3, -4].map(call));
      expect(results.map((r) => r.error !== 0n)).toEqual([false, false, false, true]);
      expect(
        results
          .slice(0, 3)
          .map((r) => readSwiftString(BigInt(ptr(r.banks)))),
      ).toEqual(
        [1, 2, 3].map((k) => `1 2 3 4 5 6 7 8 -9 10 ${k} a string long enough for the heap`),
      );
      Bun.gc(true);
    }
  });

  test("a generic function takes values by address, then its type arguments", () => {
    const text = createSwiftString("generic values travel by address");
    const n = new BigInt64Array([4n]);
    const args = new Arguments()
      .word(BigInt(ptr(text)))
      .word(BigInt(ptr(n)));
    pass(args, T.Int8, scalar(T.Int8, 3));
    args
      .word(T.String)
      .word(T.Int)
      .word(swift.types.requireWitness(T.Int, "Swift.Hashable"));
    const out = new Uint8Array(16);
    callSwift({ function: address("generic"), indirect: BigInt(ptr(out)) }, args);
    expect(readSwiftString(BigInt(ptr(out)))).toBe("generic values travel by address");
  });

  const callWith = (
    name: string,
    body: (call: ArgumentReader) => void,
    before = new Arguments(),
    after: bigint[] = [],
    indirect?: bigint,
  ) => {
    const closure = createSwiftClosure(rt, body);
    before
      .word(closure.functionPointer)
      .word(closure.context);
    for (const word of after) before.word(word);
    const out = callSwift({ function: address(name), ...(indirect ? { indirect } : {}) }, before);
    closure.release();
    return out;
  };

  test("a closure reads mixed arguments and returns a mixed struct", () => {
    let seen: unknown[] = [];
    const { banks } = callWith("callMixed", (call) => {
      const abi = valueAbi(rt, T.Mixed);
      const mixed = call.value(24, abi.registers!);
      const v = new DataView(mixed.buffer);
      const maybe = call.value(9, valueAbi(rt, optionalOf(T.Double)).registers!);
      const text = call.value(16, valueAbi(rt, T.String).registers!);
      seen = [
        v.getBigInt64(0, true),
        v.getFloat64(8, true),
        v.getInt8(16),
        maybe[8],
        readSwiftString(BigInt(ptr(text))),
      ];
      v.setBigInt64(0, 50n, true);
      v.setFloat64(8, 0.25, true);
      call.returnValue(mixed, abi.registers!);
    });
    expect(seen).toEqual([5n, 1.5, 2, 1, "a string long enough for the heap"]);
    const mixed = result(T.Mixed, banks);
    expect([mixed.getBigInt64(0, true), mixed.getFloat64(8, true), mixed.getInt8(16)]).toEqual([
      50n,
      0.25,
      2,
    ]);
  });

  test("a closure reads arguments from the stack", () => {
    const { banks } = callWith("callSpill", (call) => {
      let sum = 0;
      for (let i = 0; i < 7; i++) sum += Number(call.word());
      const byte = valueAbi(rt, T.Int8).registers!;
      sum += call.value(1, byte)[0]! * 100 + call.value(1, byte)[0]! * 1000;
      const half = call.value(8, valueAbi(rt, T.Double).registers!);
      call.returnValue(
        scalar(T.Double, sum + new DataView(half.buffer).getFloat64(0, true)),
        valueAbi(rt, T.Double).registers!,
      );
    });
    expect(result(T.Double, banks).getFloat64(0, true)).toBe(28 + 800 + 9000 + 0.5);
  });

  test("a closure with generic types takes and returns by address", () => {
    const n = new BigInt64Array([33n]);
    const out = new BigInt64Array(1);
    callWith(
      "callGeneric",
      (call) => {
        const value = new BigInt64Array(nativeBytes(call.word(), 8).slice().buffer)[0]!;
        const nine = call.word();
        new BigInt64Array(nativeBytes(call.indirect, 8).buffer)[0] = value * nine;
      },
      new Arguments().word(BigInt(ptr(n))),
      [T.Int, T.Int],
      BigInt(ptr(out)),
    );
    expect(out[0]).toBe(297n);
  });

  test("a closure returns a struct too large for registers by address", () => {
    const { banks } = callWith("callLarge", (call) => {
      const large = nativeBytes(call.word(), 40).slice();
      large[0] = 8;
      nativeBytes(call.indirect, 40).set(large);
    });
    expect(result(T.Int, banks).getBigInt64(0, true)).toBe(805n);
  });
});
