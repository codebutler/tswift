/** Async functions of every shape, against `tests/fixtures/test-async.swift`. */
import { describe, expect, test } from "bun:test";
import * as A from "../fixtures/generated/testasync";

describe("async functions", () => {
  test("integers, floats and both, on the stack too", async () => {
    expect(await A.asyncAdd(40n, 2n)).toBe(42);
    expect(await A.asyncIdentity(7n)).toBe(7);
    expect(await A.asyncDoubleAdd(1.5, 2)).toBe(3.5);
    expect(await A.asyncMixedIntDouble(3n, 1.5)).toBe(4.5);
    expect(await A.asyncEightDoubles(1, 2, 3, 4, 5, 6, 7, 8)).toBe(36);
    expect(await A.asyncTenInts(1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 1n)).toBe(1_987_654_321);
  });

  test("results of every size", async () => {
    expect(await A.asyncPair(1n, 2n)).toEqual([2, 3]);
    expect(await A.asyncFourInts(1n)).toEqual([1, 2, 3, 4]);
    expect(await A.asyncFiveInts(1n)).toEqual([1, 2, 3, 4, 5]);
    expect(await A.asyncSix(1n)).toMatchObject({ a: 1, f: 6 });
    expect(await A.asyncBigStruct(1n)).toMatchObject({ a: 1, h: 8 });
    expect(await A.asyncString(5n)).toBe("an async string result long enough to be bridged: 5");
  });

  test("an overload is chosen by its arguments", async () => {
    expect(await A.asyncFiveInts(1n, 2n, 3n, 4n, 5n)).toBe(15);
  });

  test("one that throws rejects, and leaves nothing for the next", async () => {
    expect(await A.asyncThrows(false)).toBe(42);
    await expect(A.asyncThrows(true)).rejects.toThrow();
    await expect(A.asyncThrowingPair(true)).rejects.toThrow();
    expect(await A.asyncThrowingPair(false)).toEqual([123, 456]);
  });

  test("one on the main actor runs on the main thread", async () => {
    expect(await A.mainActorAsyncReturnInt()).toBe(1);
    expect(await A.mainActorAsyncAdd(1n, 2n)).toBe(3);
  });

  test("the call does not wait", async () => {
    let settled = false;
    const sum = Promise.resolve(A.asyncAdd(1n, 1n))
      .then((n) => {
        settled = true;
        return n;
      });
    expect(settled).toBe(false);
    expect(await sum).toBe(2);
  });

  test("many at once, with the collector running", async () => {
    const calls = Array.from({ length: 100 }, (_, i) => A.asyncString(BigInt(i)));
    Bun.gc(true);
    expect(await Promise.all(calls)).toEqual(
      calls.map((_, i) => `an async string result long enough to be bridged: ${i}`),
    );
  });
});

test("a property can be async, or throw", async () => {
  const nearest = await A.Station.nearest;
  expect(nearest.name).toBe("Nearest");
  expect(nearest.platforms).toBe(7);
  expect(() => A.Station({ name: "" }).platforms).toThrow("unnamed");
  await expect(A.Station.open).rejects.toThrow("closed");
  expect(await nearest.subscript(2n)).toBe("Nearest 2");
  await expect(nearest.subscript(12n)).rejects.toThrow("no platform");
});
