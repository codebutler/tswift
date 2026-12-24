/**
 * Swift types that TypeScript has other words for: tuples, `any P`, and
 * functions that throw.
 */
import { describe, expect, test } from "bun:test";
import { UUID } from "tswift/Foundation";
import * as Swift from "tswift/Swift";
import { AnyHashable, TaskPriority } from "tswift/Swift";
import { SwiftError } from "tswift";
import { Text } from "tswift/SwiftUI";
import { swift } from "tswift/internal/swiftui/swift";
import { mounted } from "../helpers/mounted";

describe("a tuple is an array", () => {
  test("as an argument, and as a result", () => {
    const bytes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const;
    const id = UUID({ uuid: bytes });
    expect(id.uuidString).toBe("01020304-0506-0708-090A-0B0C0D0E0F10");
    expect(id.uuid).toEqual([...bytes]);
  });

  test("whichever way its elements come back", () => {
    // Both in registers; one there and one in memory; both in memory.
    const seventeen = swift.value(17n);
    expect(swift.take(swift.callMember(seventeen, "addingReportingOverflow", [5n]))).toEqual([
      22,
      false,
    ]);
    const set = Swift.Set(["a"]);
    expect<readonly unknown[]>(set.insert("a")).toEqual([false, "a"]);
    expect<readonly unknown[]>(set.insert("b")).toEqual([true, "b"]);
    expect(Number(set.count)).toBe(2);
    expect(
      swift.take(swift.callMember(seventeen, "quotientAndRemainder", [{ dividingBy: 5n }])),
    ).toEqual([3, 2]);
  });
});

test("a function that keeps its argument, or the value it is called on, gets its own", () => {
  // Swift frees what it was given: freeing it here too would leave these dangling.
  const text = (i: number): string => `a string too long to be stored in place, number ${i}`;
  const list = Swift.Set([text(0)]);
  const ids = [UUID(), UUID()];
  for (let i = 0; i < 300; i++) {
    list.insert(text(i % 50));
    list.makeIterator();
    ids.push(ids[i % 2]!);
  }
  Bun.gc(true);
  expect(Number(list.count)).toBe(50);
  expect(list.contains(text(49))).toBe(true);
});

describe("any P", () => {
  test("is what it holds", () => {
    expect(AnyHashable("text").base).toBe("text");
    expect(AnyHashable(5n).base).toBe(5);
  });

  test("a Swift value stays one", () => {
    const id = UUID();
    const back = AnyHashable(id).base as UUID;
    expect(back.uuidString).toBe(id.uuidString);
  });

  test("a protocol only classes adopt is a reference", async () => {
    // `.task` hands SwiftUI an `(any TaskExecutor)?`, which is nil.
    let ran = 0;
    const window = mounted(
      Text("a").task({ priority: TaskPriority.userInitiated }, async () => {
        ran++;
      }),
    );
    for (let i = 0; i < 200 && ran === 0; i++) await Bun.sleep(5);
    window.close();
    expect(ran).toBe(1);
  });
});

describe("a function that throws", () => {
  const letters = (): Swift.Set => Swift.Set(["a", "b"]);

  test("gives its result when it does not", () => {
    expect(letters().contains({ where: (l: unknown) => l === "b" })).toBe(true);
    expect(letters().allSatisfy((l: unknown) => l === "b")).toBe(false);
  });

  test("comes back out of the Swift function that called it", () => {
    let calls = 0;
    const run = (): boolean =>
      letters().allSatisfy(() => {
        calls++;
        throw new RangeError("not this one");
      });
    expect(run).toThrow(SwiftError);
    expect(run).toThrow("not this one");
    expect(calls).toBe(2);
  });
});
