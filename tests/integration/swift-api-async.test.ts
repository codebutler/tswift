/**
 * Swift's `async` in both directions: an async function called from TypeScript
 * gives a Promise, and an async TypeScript function is a Swift async closure.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MLComputePolicy, withMLTensorComputePolicy } from "tswift/CoreML";
import { NSURLSession } from "tswift/__C";
import { URL } from "tswift/Foundation";
import { ContinuousClock, Duration, Task, withUnsafeCurrentTask } from "tswift/Swift";
import { asSwift, SwiftError } from "tswift";
import { type RefreshAction, Text, View } from "tswift/SwiftUI";
import { objc } from "tswift/objc";
import { mounted } from "../helpers/mounted";

objc.import("Foundation");
const session = asSwift(objc.NSURLSession.sharedSession, NSURLSession);
const folder = mkdtempSync(join(tmpdir(), "tswift-async-"));
const file = join(folder, "lines.txt");
writeFileSync(file, "one\ntwo\n");
afterAll(() => rmSync(folder, { recursive: true }));

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !done(); i++) await Bun.sleep(5);
  expect(done()).toBe(true);
};

describe("calling an async function", () => {
  test("gives its result, a tuple as an array", async () => {
    const [data, response] = await session.data({ from: URL({ fileURLWithPath: file }) });
    expect(Number(data.count)).toBe(8);
    expect(objc.NSURLResponse.wrap(response).expectedContentLength as unknown).toBe(8n);
  });

  test("one Apple ships only as source", async () => {
    const from = performance.now();
    await Task.sleep({ for: Duration.milliseconds(60) });
    expect(performance.now() - from).toBeGreaterThanOrEqual(59);
  });

  test("throws what Swift throws", async () => {
    const missing = session.data({ from: URL({ fileURLWithPath: join(folder, "none") }) });
    expect(missing).toBeInstanceOf(Promise);
    await expect(missing).rejects.toBeInstanceOf(SwiftError);
  });

  test("a mutating one acts on the value", async () => {
    const lines = URL({ fileURLWithPath: file }).lines.makeAsyncIterator();
    expect(await lines.next()).toBe("one");
    expect(await lines.next()).toBe("two");
    expect(await lines.next()).toBeNull();
  });

  test("one that stays where its caller is", async () => {
    const took = await ContinuousClock().measure(async () => {
      await Bun.sleep(20);
    });
    expect((took as Duration).components[1]).toBeGreaterThanOrEqual(19_000_000_000_000_000n);
    expect(await withUnsafeCurrentTask({ body: async (task) => task !== null })).toBe(true);
    await expect(
      ContinuousClock().measure(async () => {
        throw new RangeError("no");
      }),
    ).rejects.toThrow("no");
  });

  test("many at once", async () => {
    const url = URL({ fileURLWithPath: file });
    const all = await Promise.all(
      Array.from({ length: 50 }, async () => (await session.data({ from: url }))[0].count),
    );
    expect(all.map(Number)).toEqual(Array(50).fill(8));
  });
});

describe("an async closure", () => {
  test("is awaited, and its result passed on", async () => {
    const order: string[] = [];
    const result = await withMLTensorComputePolicy(MLComputePolicy.cpuOnly, async () => {
      order.push("start");
      await Bun.sleep(5);
      order.push("end");
      return { made: "here" };
    });
    expect(result).toEqual({ made: "here" });
    expect(order).toEqual(["start", "end"]);
  });

  test("what it throws comes back", async () => {
    const failing = withMLTensorComputePolicy(MLComputePolicy.cpuOnly, async () => {
      await Bun.sleep(1);
      throw new RangeError("too far");
    });
    await expect(failing).rejects.toThrow(new RangeError("too far"));
  });

  test("task runs when a view appears", async () => {
    let ran = 0;
    const window = mounted(
      Text("a").task(async () => {
        await Bun.sleep(1);
        ran++;
      }),
    );
    await until(() => ran === 1);
    window.close();
  });

  test("refreshable is what the environment's refresh runs", async () => {
    const seen: string[] = [];
    let action: RefreshAction | null = null;
    class Content extends View {
      refresh = this.environmentValue<RefreshAction | null>("refresh");
      body() {
        action = this.refresh.value;
        return Text("a");
      }
    }
    const window = mounted(
      new Content().refreshable(async () => {
        seen.push("start");
        await Bun.sleep(5);
        seen.push("end");
      }),
    );
    await until(() => action !== null);
    await action!.callAsFunction();
    expect(seen).toEqual(["start", "end"]);
    window.close();
  });
});
