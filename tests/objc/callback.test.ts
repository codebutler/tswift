/** Objective-C calling TypeScript: a compiled program sends messages to an
 *  object that `implement` made, and calls blocks. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { describe, expect, test } from "bun:test";
import type { NSArray } from "tswift/objc/Foundation/NSArray";
import { NSBlockOperation } from "tswift/objc/Foundation/NSBlockOperation";
import { NSItemProvider } from "tswift/objc/Foundation/NSItemProvider";
import { NSMutableArray } from "tswift/objc/Foundation/NSMutableArray";
import { NSMutableIndexSet } from "tswift/objc/Foundation/NSMutableIndexSet";
import { NSNumber } from "tswift/objc/Foundation/NSNumber";
import { NSString } from "tswift/objc/Foundation/NSString";
import { NSObject } from "tswift/objc/ObjCRuntime/NSObject";
import { autoreleasepool, objc } from "tswift/objc";
import { createTypedBlock } from "tswift/internal/objc/block";
import type { Callback } from "tswift/internal/objc/callback";
import { implement, type Implementation } from "tswift/internal/objc/implement";
import { callbackCount, takeCallbackErrors } from "tswift/internal/runtime/cross-thread";
import { drainReleasedCallbacks } from "tswift/internal/runtime/callback-release";

const { u64, i16, i32, i64, f64, bool, void: nothing } = FFIType;
const store = { args: [u64, u64, FFIType.ptr], returns: nothing } as const;
const give = { args: [u64, u64, u64], returns: nothing } as const;
const { symbols: fixture } = dlopen(
  new URL("../fixtures/libobjc-callback-fixture.dylib", import.meta.url).pathname,
  {
    fixture_registers: { args: [u64, u64], returns: f64 },
    fixture_stack: { args: [u64, u64], returns: i16 },
    fixture_int: { args: [u64, u64], returns: i32 },
    fixture_store_four_doubles: store,
    fixture_store_three_floats: store,
    fixture_store_mixed: store,
    fixture_store_small: store,
    fixture_store_large: store,
    fixture_call_on_thread: { args: [u64, u64, u64], returns: u64 },
    fixture_done: { args: [u64], returns: bool },
    fixture_result: { args: [u64], returns: u64 },
    fixture_call_and_release: { args: [u64, u64, u64], returns: nothing },
    fixture_retained_result: { args: [u64, u64], returns: u64 },
    fixture_give_scalars: give,
    fixture_give_large: give,
    fixture_give_taker: give,
    fixture_give_maker: give,
    fixture_give_nothing: { args: [u64, u64], returns: nothing },
    fixture_gives_back: { args: [u64, u64, u64], returns: bool },
    fixture_call_given: { args: [u64, u64, i64], returns: i64 },
  },
);

const SELECTOR = objc.sel("probe");
/** An object with one method, `probe`, of any type. */
const having = (encoding: string, probe: Implementation[string]): bigint =>
  implement(null, "", { probe: ["-probe", encoding] }, { probe })._ptr;

const FOUR = "{four=dddd}",
  FLOATS = "{three=fff}",
  MIXED = "{mixed=qd}",
  LARGE = "{large=qqq}",
  SMALL = "{small=Cis}",
  NESTED = "{nested={?=ic}c}";
const four = (a: number): object => ({ field0: a, field1: a + 1, field2: a + 2, field3: a + 3 });
const floats = (a: number): object => ({ field0: a, field1: a + 1, field2: a + 2 });

describe("what a method is given", () => {
  test("in registers", () => {
    let given: unknown[] = [];
    const object = having(`d@:cCf${FOUR}${MIXED}B`, (...args) => {
      given = args;
      return 2.5;
    });
    expect(fixture.fixture_registers(object, SELECTOR)).toBe(2.5);
    expect(given).toEqual([-5, 250, 1.5, four(1), { field0: -7n, field1: 0.25 }, true]);
  });

  test("by address and on the stack", () => {
    let given: unknown[] = [];
    const object = having(
      `s@:${LARGE}${SMALL}${NESTED}${FOUR}q${FLOATS}${FOUR}${MIXED}cs${FLOATS}fcd`,
      (...args) => {
        given = args;
        return -300;
      },
    );
    expect(fixture.fixture_stack(object, SELECTOR)).toBe(-300);
    expect(given).toEqual([
      { field0: 1n, field1: -2n, field2: 3n },
      { field0: 200, field1: -70000, field2: -300 },
      { field0: 9, field1: -9, field2: 8 },
      four(1),
      11n,
      floats(0.5),
      four(5),
      { field0: 12n, field1: 12.5 },
      -1,
      -2,
      floats(3.5),
      6.5,
      -3,
      7.5,
    ]);
  });

  test("by an encoding that is long", () => {
    const made = implement(
      null,
      "",
      { probe: ["-probe:n:", `i@:^{long=${"q".repeat(2000)}}i`] },
      { probe: (_pointer: bigint, n: number) => n },
    );
    expect(
      (made as typeof made & { probe_n(pointer: bigint, n: number): number }).probe_n(1n << 40n, 7),
    ).toBe(7);
  });

  test("objects, which it can keep", () => {
    const kept: NSObject[] = [];
    const object = having("v@:@", (n) => {
      kept.push(n as NSObject);
    });
    // One nothing else has: only the fixture has a reference, and gives it up.
    const address = objc.msg0(objc.msg0(objc.cls("NSObject"), "alloc"), "init");
    fixture.fixture_call_and_release(object, SELECTOR, address);
    expect(kept[0]!._ptr).toBe(address);
    expect(objc.msg0(address, "retainCount")).toBe(1n);
    let nil: unknown = "not called";
    fixture.fixture_call_and_release(
      having("v@:@", (n) => {
        nil = n;
      }),
      SELECTOR,
      0n,
    );
    expect(nil).toBeNull();
  });
});

describe("what a method gives", () => {
  const result = (
    type: "four_doubles" | "three_floats" | "mixed" | "small" | "large",
    encoding: string,
    value: unknown,
  ): DataView => {
    const out = new Uint8Array(32);
    fixture[`fixture_store_${type}`](
      having(`${encoding}@:`, () => value),
      SELECTOR,
      ptr(out),
    );
    return new DataView(out.buffer);
  };

  test("a struct, by its shape", () => {
    const doubles = result("four_doubles", FOUR, four(1));
    expect([0, 8, 16, 24].map((at) => doubles.getFloat64(at, true))).toEqual([1, 2, 3, 4]);
    const singles = result("three_floats", FLOATS, [0.5, 1.5, 2.5]);
    expect([0, 4, 8].map((at) => singles.getFloat32(at, true))).toEqual([0.5, 1.5, 2.5]);
    const both = result("mixed", MIXED, { field0: 0x1122334455667788n, field1: 2.5 });
    expect([both.getBigInt64(0, true), both.getFloat64(8, true)]).toEqual([
      0x1122334455667788n,
      2.5,
    ]);
    const packed = result("small", SMALL, { field0: 200, field1: -70000, field2: -300 });
    expect([packed.getUint8(0), packed.getInt32(4, true), packed.getInt16(8, true)]).toEqual([
      200, -70000, -300,
    ]);
    const memory = result("large", LARGE, { field0: 1n, field1: -2n, field2: 3n });
    expect([0, 8, 16].map((at) => memory.getBigInt64(at, true))).toEqual([1n, -2n, 3n]);
  });

  test("a small number, whose register is all of it", () => {
    expect(
      fixture.fixture_int(
        having("c@:", () => -3),
        SELECTOR,
      ),
    ).toBe(-3);
  });

  test("an object, which outlives what TypeScript has of it", async () => {
    const object = having("@@:", () =>
      NSString.alloc()
        .initWithUTF8String("made by the method and longer than a pointer"),
    );
    const address = fixture.fixture_retained_result(object, SELECTOR) as bigint;
    for (let i = 0; i < 5; i++) {
      Bun.gc(true);
      await Bun.sleep(5);
    }
    expect(NSString.wrap(address, "retained").UTF8String).toBe(
      "made by the method and longer than a pointer",
    );
    const text = fixture.fixture_retained_result(
      having("@@:", () => "text is a string as well"),
      SELECTOR,
    ) as bigint;
    expect(NSString.wrap(text, "retained").UTF8String).toBe("text is a string as well");
    expect(
      fixture.fixture_retained_result(
        having("@@:", () => null),
        SELECTOR,
      ),
    ).toBe(0n);
  });

  test("nothing, if it throws", () => {
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(
        fixture.fixture_int(
          having("c@:", () => {
            throw new Error("not today");
          }),
          SELECTOR,
        ),
      ).toBe(0);
    } finally {
      console.error = quiet;
    }
    expect(takeCallbackErrors().map(String)).toEqual(["Error: not today"]);
  });
});

// Nothing here runs CoreFoundation's run loop: a program without a window has
// only bun's.
test("a method called on another thread runs here, and its caller waits", async () => {
  const given = NSString.stringWithUTF8String("an argument that is longer than a pointer")!;
  const call = fixture.fixture_call_on_thread(
    having("Q@:@", (s) => BigInt((s as NSString).length) * 2n),
    SELECTOR,
    given._ptr,
  );
  for (let i = 0; i < 400 && !fixture.fixture_done(call); i++) await Bun.sleep(5);
  expect(fixture.fixture_done(call)).toBe(true);
  expect(fixture.fixture_result(call)).toBe(given.length * 2n);
});

describe("a block", () => {
  const list = (...values: number[]): NSArray<NSNumber> => {
    const all = NSMutableArray.alloc()
      .init();
    for (const value of values) all.addObject(NSNumber.numberWithInt(value));
    return all as unknown as NSArray<NSNumber>;
  };

  test("is given objects, and gives an answer", () => {
    const seen: [number, bigint][] = [];
    list(11, 22, 33).enumerateObjectsUsingBlock((n, i) => {
      seen.push([n.intValue, i]);
    });
    expect(seen).toEqual([
      [11, 0n],
      [22, 1n],
      [33, 2n],
    ]);
    expect(list(11, 22, 33).indexOfObjectPassingTest((n) => n.intValue === 22)).toBe(1n);
    const sorted = list(2, 3, 1).sortedArrayUsingComparator((a, b) =>
      BigInt((b as NSNumber).intValue - (a as NSNumber).intValue),
    );
    expect([0n, 1n, 2n].map((i) => sorted.objectAtIndex(i).intValue)).toEqual([3, 2, 1]);
  });

  test("is given a struct", () => {
    const indexes = NSMutableIndexSet.alloc()
      .init();
    indexes.addIndexesInRange([3n, 4n]);
    indexes.addIndexesInRange([20n, 1n]);
    const ranges: unknown[] = [];
    indexes.enumerateRangesUsingBlock((range) => {
      ranges.push(range);
    });
    expect(ranges).toEqual([
      { location: 3n, length: 4n },
      { location: 20n, length: 1n },
    ]);
  });

  test("is let go once nothing has it", () => {
    drainReleasedCallbacks();
    const before = callbackCount();
    autoreleasepool(() => {
      for (let i = 0; i < 20; i++) list(1).enumerateObjectsUsingBlock(() => {});
    });
    drainReleasedCallbacks();
    expect(callbackCount()).toBe(before);
  });
});

test("an object that conforms says so", () => {
  const made = implement(
    "NSCopying",
    "/System/Library/Frameworks/Foundation.framework/Foundation",
    { copyWithZone: ["-copyWithZone:", "@@:^{_NSZone=}"] },
    { copyWithZone: () => "a copy" },
  );
  const object = NSObject.wrap(made);
  expect(object.respondsToSelector(objc.sel("copyWithZone:"))).toBe(true);
  expect((object.copy() as NSString).UTF8String).toBe("a copy");
});

describe("a block that a method is given", () => {
  /** The function a method was given for the block that `kind` makes, which has
   *  one of TypeScript's in it that gives 100 more than it is given. */
  const handler = (
    kind: "scalars" | "large" | "taker" | "maker",
    encoding: string,
    during: (fn: Callback) => void = () => {},
  ): Callback => {
    let given: Callback | null = null;
    const captured = createTypedBlock(COUNTER, (n) => (n as bigint) + 100n);
    fixture[`fixture_give_${kind}`](
      having(`v@:@?<${encoding}>`, (fn) => {
        given = fn as Callback;
        during(given);
      }),
      SELECTOR,
      captured.ptr,
    );
    captured.destroy();
    expect(given).toBeFunction();
    return given!;
  };
  const COUNTER = {
    returns: { kind: "int", bits: 64, signed: true },
    params: [{ kind: "int", bits: 64, signed: true }],
  } as const;
  const SCALARS = `d@?@c${MIXED}Bf`;

  test("is a function, during the call and after it", () => {
    const call = (fn: Callback): unknown =>
      fn("text is an object", -3, { field0: 20n, field1: 0.25 }, true, 0.5);
    let during: unknown;
    const fn = handler("scalars", SCALARS, (given) => {
      during = call(given);
    });
    expect(during).toBe(11117.75);
    // What was on the stack is gone.
    expect(call(fn)).toBe(11117.75);
    expect(fn(null, 1, [2n, 0.5], false, 0)).toBe(103.5);
  });

  test("takes and gives a struct that goes by address", () => {
    expect(handler("large", `${LARGE}@?${LARGE}`)([1n, 2n, -3n])).toEqual({
      field0: 101n,
      field1: 2n,
      field2: -3n,
    });
  });

  test("takes a function, and gives one", () => {
    const take = handler("taker", "q@?@?<q@?q>");
    expect(take((n: bigint) => n * 2n)).toBe(110n);
    expect(take(null)).toBe(-1n);
    const make = handler("maker", "@?<q@?q>@?r*");
    expect((make("yes") as Callback)(1n)).toBe(101n);
    expect(make("no")).toBeNull();
    // A function that stands for a block is that block.
    expect(take(make("yes"))).toBe(205n);
  });

  test("wants all of its arguments", () => {
    expect(() => handler("taker", "q@?@?<q@?q>")()).toThrow("takes 1 argument, and was given 0");
  });

  test("is null for nil, and an address if nothing says what it takes", () => {
    let given: unknown = "not called";
    fixture.fixture_give_nothing(
      having("v@:@?<q@?q>", (fn) => {
        given = fn;
      }),
      SELECTOR,
    );
    expect(given).toBeNull();
    fixture.fixture_give_nothing(
      having("v@:@?", (fn) => {
        given = fn;
      }),
      SELECTOR,
    );
    expect(given).toBe(0n);
  });

  test("is let go once nothing has the function", async () => {
    drainReleasedCallbacks();
    const before = callbackCount();
    // Each method keeps its own.
    const given: Callback[] = [];
    const object = having("v@:@?<q@?@?<q@?q>>", (fn) => {
      given.push(fn as Callback);
    });
    for (let i = 0; i < 20; i++) {
      const captured = createTypedBlock(COUNTER, (n) => n);
      fixture.fixture_give_taker(object, SELECTOR, captured.ptr);
      captured.destroy();
    }
    drainReleasedCallbacks();
    expect(callbackCount()).toBe(before + 21);
    given.length = 0;
    for (let i = 0; i < 20 && callbackCount() > before + 3; i++) {
      Bun.gc(true);
      await Bun.sleep(5);
      drainReleasedCallbacks();
    }
    // The collector can miss what a register still has.
    expect(callbackCount()).toBeLessThanOrEqual(before + 3);
  });

  test("goes back as itself", () => {
    const block = createTypedBlock(COUNTER, (n) => n);
    expect(
      fixture.fixture_gives_back(
        having("@?<q@?q>@:@?<q@?q>", (fn) => fn),
        SELECTOR,
        block.ptr,
      ),
    ).toBe(true);
    block.destroy();
  });

  test("can be what a method gives", () => {
    expect(
      fixture.fixture_call_given(
        having("@?<q@?q>@:", () => (n: bigint) => n + 1n),
        SELECTOR,
        41n,
      ),
    ).toBe(42n);
    expect(
      fixture.fixture_call_given(
        having("@?<q@?q>@:", () => null),
        SELECTOR,
        41n,
      ),
    ).toBe(-1n);
  });
});

test("Foundation reads the type of a method that is given a block", () => {
  const made = NSObject.wrap(
    implement(
      null,
      "",
      { probe: ["-probe:n:", "v36@0:8@?<v@?q{mixed=qd}>16i24"] },
      { probe: () => {} },
    ),
  );
  const signature = made.methodSignatureForSelector(objc.sel("probe:n:"))!;
  expect(signature.numberOfArguments).toBe(4n);
  expect(signature.getArgumentTypeAtIndex(3n)).toBe("i");
});

test("a property that is a block is a function", () => {
  const operation = NSBlockOperation.alloc()
    .init();
  expect(operation.completionBlock).toBeNull();
  let calls = 0;
  operation.completionBlock = () => {
    calls++;
  };
  operation.completionBlock!();
  expect(calls).toBe(1);
});

test("a block that a block is given is a function", async () => {
  const provider = NSItemProvider.alloc()
    .init();
  provider.registerDataRepresentationForTypeIdentifier_visibility_loadHandler(
    "public.plain-text",
    0n,
    (completion) => {
      completion(
        NSString.stringWithUTF8String("from TypeScript")!
          .dataUsingEncoding(4n),
        null,
      );
      return null;
    },
  );
  const loaded = Promise.withResolvers<string | null>();
  provider.loadDataRepresentationForTypeIdentifier_completionHandler(
    "public.plain-text",
    (data) => {
      loaded.resolve(
        data === null
          ? null
          : NSString.alloc()
              .initWithData_encoding(data, 4n)!.UTF8String,
      );
    },
  );
  expect(await loaded.promise).toBe("from TypeScript");
});
