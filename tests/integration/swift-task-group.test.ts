/** An async closure written in TypeScript is part of the Swift task that runs
 *  it: what it calls sees that task, before and after an `await`. */
import { describe, expect, test } from "bun:test";
import * as Swift from "tswift/Swift";
import type { Inout } from "tswift/internal/swiftui/types";

const later = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

describe("a task group", () => {
  test("runs the tasks added to it, and gives what each returned", async () => {
    const sum = await Swift.withTaskGroup(
      { of: Swift.Int, returning: Swift.Int },
      async (group) => {
        group.addTask(() => 1n);
        group.addTask(async () => {
          await later(5);
          return 2n;
        });
        await later(1);
        group.addTask(() => 3n);
        let total = 0;
        for (let n = await group.next(); n !== null; n = await group.next()) total += Number(n);
        expect(group.isEmpty).toBe(true);
        return total;
      },
    );
    expect(Number(sum)).toBe(6);
  });

  test("lets its tasks run at the same time", async () => {
    const order: string[] = [];
    await Swift.withDiscardingTaskGroup(async (group) => {
      group.addTask(async () => {
        order.push("a starts");
        await later(30);
        order.push("a ends");
      });
      group.addTask(async () => {
        order.push("b starts");
        await later(1);
        order.push("b ends");
      });
    });
    expect(order).toEqual(["a starts", "b starts", "b ends", "a ends"]);
  });

  test("throws what one of its tasks throws", async () => {
    await expect(
      Swift.withThrowingTaskGroup({ of: Swift.Int, returning: Swift.Int }, async (group) => {
        group.addTask(() => {
          throw new Error("not this one");
        });
        return Number(await group.next());
      }),
    ).rejects.toThrow("not this one");
  });

  test("cancels them, which they can see", async () => {
    const seen: boolean[] = [];
    await Swift.withTaskGroup({ of: Swift.Bool, returning: Swift.Bool }, async (group) => {
      const cancelled = (): boolean => Swift.withUnsafeCurrentTask((task) => task!.isCancelled);
      group.addTask(async () => {
        seen.push(cancelled());
        while (!cancelled()) await later(1);
        seen.push(cancelled());
        return true;
      });
      await later(10);
      group.cancelAll();
      await group.waitForAll();
      return true;
    });
    expect(seen).toEqual([false, true]);
  });

  test("can be inside another's task", async () => {
    const all = await Swift.withTaskGroup(
      { of: Swift.Int, returning: Swift.Int },
      async (outer) => {
        outer.addTask(async () =>
          Number(
            await Swift.withTaskGroup({ of: Swift.Int, returning: Swift.Int }, async (inner) => {
              inner.addTask(() => 20n);
              return Number(await inner.next()) + 1;
            }),
          ),
        );
        return Number(await outer.next()) * 2;
      },
    );
    expect(Number(all)).toBe(42);
  });
});

type Group = Inout<Swift.TaskGroup>;
const group = (body: (group: Group) => unknown): Promise<unknown> =>
  Swift.withTaskGroup({ of: Swift.Int, returning: Swift.Int }, body);
const one = (value: bigint): Promise<unknown> =>
  group(async (g) => {
    g.addTask(async () => {
      await later(1);
      return value;
    });
    return g.next();
  });

describe("an async closure", () => {
  test("can call several functions at a time, the first of them in its task", async () => {
    const sum = await group(async () => {
      const all = await Promise.all([one(1n), one(2n), one(3n)]);
      return all.reduce<number>((a, b) => a + Number(b), 0);
    });
    expect(Number(sum)).toBe(6);
  });

  test("ends after a call that it does not wait for", async () => {
    let ended = false;
    await group((g) => {
      g.addTask(async () => {
        await later(10);
        ended = true;
        return 1n;
      });
      void g.next();
      return 0;
    });
    expect(ended).toBe(true);
  });

  test("cannot use what a function it has not waited for is changing", async () => {
    await expect(
      Swift.withThrowingTaskGroup({ of: Swift.Int, returning: Swift.Int }, async (g) => {
        g.addTask(async () => {
          await later(5);
          return 1n;
        });
        const next = g.next();
        try {
          g.addTask(() => 2n);
        } finally {
          await next;
        }
        return 0;
      }),
    ).rejects.toThrow(".next has not returned");
  });

  test("cannot change its argument while it runs a function it has not waited for", async () => {
    await expect(
      Swift.withThrowingTaskGroup({ of: Swift.Int, returning: Swift.Int }, async (g) => {
        const other = one(1n);
        try {
          g.addTask(() => 2n);
        } finally {
          await other;
        }
        return 0;
      }),
    ).rejects.toThrow("addTask");
  });

  test("is told of its cancellation", async () => {
    const seen: string[] = [];
    await group(async (g) => {
      g.addTask(async () => {
        await Swift.withTaskCancellationHandler({
          operation: async () => {
            seen.push("waits");
            await later(20);
            return 1n;
          },
          onCancel: () => {
            seen.push("cancelled");
          },
        });
        return 1n;
      });
      // One that is cancelled before it starts is told of that first.
      while (seen.length === 0) await later(1);
      g.cancelAll();
      return g.next();
    });
    expect(seen).toEqual(["waits", "cancelled"]);
  });

  test("a thousand of them", async () => {
    const sum = await group(async (g) => {
      for (let i = 0; i < 1000; i++)
        g.addTask(async () => {
          if (i % 3 === 0) await Promise.resolve();
          return BigInt(i);
        });
      let total = 0;
      for (let n = await g.next(); n !== null; n = await g.next()) total += Number(n);
      return total;
    });
    expect(Number(sum)).toBe(499500);
  });
});

test("there is no task outside of one", () => {
  expect(Swift.withUnsafeCurrentTask((task) => task === null)).toBe(true);
});
