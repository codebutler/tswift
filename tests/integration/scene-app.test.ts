/**
 * SwiftUI's own scene machinery, driven from TypeScript.
 *
 * The windows a `WindowGroup` makes are SwiftUI's, with its toolbar, title and
 * restoration behaviour. An NSWindow holding an NSHostingView is not the same
 * thing. Runs in a child process: launching NSApplication is once per process.
 */
import { expect, test } from "bun:test";

async function run(helper: string): Promise<Record<string, unknown>> {
  const child = Bun.spawn(
    [process.execPath, new URL(`helpers/${helper}`, import.meta.url).pathname],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, err).toBe(0);
  return JSON.parse(
    out
      .trim()
      .split("\n")
      .at(-1)!,
  ) as Record<string, unknown>;
}

test("a WindowGroup built in TypeScript opens a SwiftUI window", async () => {
  const line = await run("scene-host-child.ts");
  expect(line.count).toBe(1);
  expect(line.className).toContain("SwiftUI");
  expect((line.frame as { width: number }).width).toBeGreaterThan(0);
}, 30_000);

// Layout depends on it: a segmented control in an inspector opened from the
// toolbar is 159 points wide with the update cycle, as in a Swift app, and 145
// without. Which updates it drives depends on when they happen, in Swift too;
// without it, none are.
test("AppKit's update cycle runs, as under -[NSApplication run]", async () => {
  const { updates, inCycle } = await run("update-cycle-child.ts");
  expect(updates).toBe(40);
  expect(inCycle).toBeGreaterThan(0);
}, 30_000);

// With keyboard navigation on, what has the focus has a ring around it. A Swift
// app's window opens during one of SwiftUI's updates, before its content can
// take the focus, so the sidebar button in the toolbar has it. Opened from
// anywhere else, the window starts at the button in its content. Without
// keyboard navigation no button can have it, and the sidebar's list does. That
// is a setting of the user's which AppKit does not read from the process's own
// defaults; CI turns it on.
test("a window starts with the focus where a Swift app's does", async () => {
  const { name, fromTop, keyboard } = await run("first-focus-child.ts");
  expect(name).toBe(keyboard ? "SwiftUI.KeyViewProxy" : "SwiftUI.SwiftUIOutlineListView");
  if (keyboard) expect(fromTop).toBeLessThan(20);
}, 30_000);
