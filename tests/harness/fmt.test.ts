import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "@tswift/fmt";

const formatted = async (source: string): Promise<string> =>
  (await format(new Map([["a.ts", source]]))).get("a.ts")!;

test("each call of a chain has a line of its own", async () => {
  const lines = ["const title = Text(name)", "  .font(Font.title)", "  .bold();", ""].join("\n");
  expect(await formatted("const title = Text(name).font(Font.title).bold();")).toBe(lines);
  expect(await formatted(lines)).toBe(lines);
});

test("what is around a chain makes room for it", async () => {
  expect(await formatted("Button(add, () => Text(name).font(Font.title).bold());")).toBe(
    ["Button(add, () =>", "  Text(name)", "    .font(Font.title)", "    .bold(),", ");", ""].join(
      "\n",
    ),
  );
});

test("one call is not a chain", async () => {
  for (const line of [
    "Text(name).bold();",
    "expect(a).not.toBe(b);",
    "Canvas.alloc();",
    "a.b.c.d(e);",
  ]) {
    expect(await formatted(line)).toBe(`${line}\n`);
  }
});

test("a property goes with the call after it", async () => {
  expect(await formatted("a.b().c!.d()?.e()[0].f().g;")).toBe(
    ["a", "  .b()", "  .c!.d()", "  ?.e()[0]", "  .f().g;", ""].join("\n"),
  );
});

test("an object that is made begins a chain", async () => {
  expect(await formatted("const a = new Path().move(b).line(c);")).toBe(
    ["const a = new Path()", "  .move(b)", "  .line(c);", ""].join("\n"),
  );
});

test("a string is not broken up for what is in it", async () => {
  const line = "const a = `${b.c().d().e()}`;\n";
  expect(await formatted(line)).toBe(line);
});

test("comments stay where they are", async () => {
  const lines = ["a.b() // one", "  // two", "  .c()", "  .d();", ""].join("\n");
  expect(await formatted(lines)).toBe(lines);
});

test("a file that is not TypeScript is formatted too, and one with an error is refused", async () => {
  expect((await format(new Map([["a.json", `{"a":1}`]]))).get("a.json")).toBe(`{ "a": 1 }\n`);
  await expect(formatted("const = ;")).rejects.toThrow("a.ts");
});

test("bun fmt runs it, and --check only looks", () => {
  const run = Bun.spawnSync([process.execPath, "fmt", "--check", "package.json"], {
    cwd: join(import.meta.dir, "../.."),
  });
  expect(run.stdout.toString()).toContain("1 files are formatted");
  expect(run.exitCode).toBe(0);
});

test("a configuration that lies in the folder for temporary files is not ours", () => {
  const temporary = mkdtempSync(join(tmpdir(), "fmt-test-"));
  try {
    writeFileSync(join(temporary, ".oxfmtrc.json"), `{ "printWidth": 40, "semi": false }`);
    writeFileSync(join(temporary, "bunfig.toml"), "[fmt]\nprintWidth = 40\n");
    writeFileSync(join(temporary, ".gitignore"), "*.md\n");
    const run = Bun.spawnSync([process.execPath, "fmt", "--check"], {
      cwd: join(import.meta.dir, "../.."),
      env: { ...process.env, TMPDIR: temporary },
    });
    expect(run.stdout.toString()).toContain("files are formatted");
  } finally {
    rmSync(temporary, { recursive: true });
  }
});
