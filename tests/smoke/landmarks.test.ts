import { expect, test } from "bun:test";

/** The app itself, as `bun run` starts it: Apple's photographs are missing, so
 *  this says nothing about how it looks. */
test("the Landmarks app opens its window and shows a landmark", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      "./tests/smoke/helpers/landmarks-probe.ts",
      "examples/landmarks/LandmarksApp.ts",
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, TSWIFT_SILENT_WINDOWS: "1" } },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, err).toBe(0);
  expect(err).toBe("");
  expect(
    JSON.parse(
      out
        .trim()
        .split("\n")
        .at(-1)!,
    ),
  ).toEqual({
    // No Dock icon, no focus.
    policy: 1,
    windows: 1,
    // The size of the window reached the model.
    measured: true,
    // Changing the model's navigation path opened the detail screen.
    opened: 1016,
  });
}, 60_000);
