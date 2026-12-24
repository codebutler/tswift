/** Whether a property gives what its type says, for all that need no argument. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declaredTypes } from "../helpers/declared-types";

setDefaultTimeout(180_000);

interface Report {
  readonly wrong: readonly string[];
  readonly stopped: readonly string[];
  readonly fine: number;
}

test("every property gives what its type says", async () => {
  const dir = mkdtempSync(join(tmpdir(), "declared-values-"));
  try {
    const [shapes, log, report] = ["shapes.json", "log", "report.json"].map((f) =>
      join(dir, f),
    ) as [string, string, string];
    writeFileSync(shapes, JSON.stringify([...declaredTypes()]));
    // One that stops the program is left out the next time.
    let output = "";
    for (let i = 0; i < 12 && !existsSync(report); i++) {
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "helpers/read-properties-child.ts"),
          shapes,
          log,
          report,
        ],
        { stdout: "ignore", stderr: "pipe" },
      );
      output = await new Response(child.stderr).text();
      await child.exited;
    }
    if (!existsSync(report))
      throw new Error(
        `it never finished; the last time it stopped at ${readFileSync(log, "utf8").trimEnd().split("\n").at(-1)}:\n${output}`,
      );
    const { wrong, stopped, fine } = (await Bun.file(report)
      .json()) as Report;
    expect(wrong).toEqual([]);
    // Apple's own `fatalError`s: most are of a type that has no value, or a body
    // nobody is to ask for, and the last is of a buffer that is empty.
    expect([...stopped].sort()).toEqual([
      "CoreTransferable.TupleTransferRepresentation#body",
      "FoundationModels.Instructions#body",
      "Swift.Never._primitivePlottableKind",
      "Swift.Never.generationSchema",
      "Swift.Never.transferRepresentation",
      "Swift._ValidUTF8Buffer#last",
    ]);
    expect(fine).toBeGreaterThan(4000);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
