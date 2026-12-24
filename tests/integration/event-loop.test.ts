import { expect, test } from "bun:test";

test("an app sleeps until something happens, and then not a moment longer", async () => {
  const child = Bun.spawn([process.execPath, "tests/integration/helpers/event-loop-child.ts"], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 25_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, `${out}${err}`).toBe(0);
  const { late, idle, ticking, ticks } = JSON.parse(out) as {
    late: Record<string, number>;
    idle: number;
    ticking: number;
    ticks: number;
  };
  // Without a limit to its waiting, what does not wake the loop would not come
  // at all. This leaves room for a busy machine.
  for (const [what, ms] of Object.entries(late)) expect(ms, what).toBeLessThan(500);
  expect(Object.keys(late)).toHaveLength(14);
  // Turns in a second: about 2, and 250 if bun's queue is not found, when the
  // loop looks every 4 ms.
  expect(idle).toBeLessThan(20);
  // One for each tick, and some for what else there is.
  expect(ticks).toBeGreaterThan(10);
  expect(ticking).toBeLessThan(ticks * 3);
}, 30_000);
