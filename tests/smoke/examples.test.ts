import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The apps as `bun run` starts them. What they show is tested in
 *  `tests/integration`, without a process for each. */
test.concurrent.each([
  "examples/todo/TodoApp.ts",
  "examples/sketch/SketchApp.ts",
  "examples/kitchen-sink/KitchenSinkApp.ts",
  "examples/chat/ChatApp.ts",
])(
  "%s opens its window",
  async (example) => {
    // Where the chat keeps its conversations; the others do not look at it.
    const folder = mkdtempSync(join(tmpdir(), "example-"));
    const child = Bun.spawn(
      [process.execPath, "--preload", "./tests/smoke/helpers/window-probe.ts", example, folder],
      {
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, TSWIFT_SILENT_WINDOWS: "1" },
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    rmSync(folder, { recursive: true });
    expect(code, err).toBe(0);
    expect(err).toBe("");
    // No Dock icon, no focus.
    expect(
      JSON.parse(
        out
          .trim()
          .split("\n")
          .at(-1)!,
      ),
    ).toEqual({ policy: 1, contents: true });
  },
  60_000,
);
