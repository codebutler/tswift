import { expect, test } from "bun:test";
import { mainQueue } from "tswift/internal/runtime/main-queue";

/** While something waits for a task this runs every other millisecond, on the
 *  thread that everything else waits for. */
test("a turn of the main queue with nothing in it takes no time", () => {
  const queue = mainQueue();
  let fastest = Infinity;
  // The fastest, as anything can hold up a few of them on a busy machine.
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    queue.turn();
    fastest = Math.min(fastest, performance.now() - start);
  }
  expect(fastest).toBeLessThan(0.5);
});
