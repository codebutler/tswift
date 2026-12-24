/** What an app's loop does with everything JavaScript can wait for, with no
 *  limit on how long it waits in AppKit: whatever does not wake it never comes. */
import { watch } from "node:fs";
import { launchApp } from "tswift";
import { runEvents, turns } from "tswift/internal/application";
import * as Swift from "tswift/Swift";
import { NSTimer } from "tswift/objc/Foundation";

// Before the app, so that bun's queue is not the only one when it is looked for.
const worker = new Worker(
  URL.createObjectURL(new Blob(["onmessage = (e) => setTimeout(() => postMessage(e.data), 50)"])),
);

launchApp({ silent: true });
void runEvents(Infinity);

const late: Record<string, number> = {};
/** How many milliseconds after it was due `what` came. */
async function measure(name: string, due: number, what: () => Promise<unknown>): Promise<void> {
  const start = performance.now();
  await what();
  late[name] = performance.now() - start - due;
}
/** Run a function where nothing but AppKit's wait is below it. */
const inside = <T>(run: () => Promise<T>): Promise<T> =>
  new Promise((done) => {
    NSTimer.scheduledTimerWithTimeInterval_repeats_block(0.02, false, () => {
      done(run());
    });
  });
const later = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

// Let what starting an app leaves behind be over.
await later(300);

await measure("a timer", 50, () => later(50));
await measure("Bun.sleep", 50, () => Bun.sleep(50));
await measure("an interval", 100, async () => {
  let ticks = 0;
  await new Promise<void>((done) => {
    const interval = setInterval(() => {
      if (++ticks < 5) return;
      clearInterval(interval);
      done();
    }, 20);
  });
});
await measure("immediates, each from the last", 0, async () => {
  for (let i = 0; i < 20; i++)
    await new Promise((done) => {
      setImmediate(done);
    });
});
await measure("a process that ends", 100, () => Bun.spawn(["/bin/sleep", "0.1"]).exited);
await measure("a promise from inside the wait", 20, () => inside(() => Promise.resolve()));
await measure("a timer from inside the wait", 50, () =>
  inside(async () => {
    await Promise.resolve();
    await later(30);
  }),
);
await measure("a process from inside the wait", 120, () =>
  inside(() => Bun.spawn(["/bin/sleep", "0.1"]).exited),
);
await measure("a file from inside the wait", 20, () =>
  inside(() =>
    Bun.file(import.meta.path)
      .text(),
  ),
);
const server = Bun.serve({
  port: 0,
  fetch: async () => {
    await later(20);
    return new Response("hello");
  },
});
await measure("a request to its own server", 20, async () => (await fetch(server.url)).text());
await measure("a request from inside the wait", 40, () =>
  inside(async () => (await fetch(server.url)).text()),
);
const answer = (): Promise<unknown> =>
  new Promise((done) => {
    worker.onmessage = done;
    worker.postMessage(1);
  });
await answer();
await measure("a worker", 50, answer);
await measure("a Swift task", 50, () => Swift.Task.sleep({ nanoseconds: 50_000_000n }));

const always = setInterval(() => {}, 0);
await measure("Swift tasks beside a timer that is always due", 50, async () => {
  for (let i = 0; i < 5; i++) await Swift.Task.sleep({ nanoseconds: 10_000_000n });
});
clearInterval(always);

/** How many turns the loop has in a second. */
async function turnsInASecond(): Promise<number> {
  await later(200);
  const before = turns();
  await later(1000);
  return turns() - before;
}
let ticks = 0;
const interval = setInterval(() => {
  ticks++;
}, 16);
const ticking = await turnsInASecond();
clearInterval(interval);

// Things that are open and have nothing to say must not wake it.
const child = Bun.spawn(["/bin/cat"], { stdin: "pipe", stdout: "pipe" });
const quiet = watch(import.meta.dir, () => {});
const idle = await turnsInASecond();

quiet.close();
child.kill();
console.log(JSON.stringify({ late, idle, ticking, ticks }));
process.exit(0);
