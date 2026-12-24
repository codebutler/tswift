import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { bin, exports, files, scripts } from "tswift/package.json";
import { BUILT, GENERATED_SENTINEL } from "../../packages/tswift/scripts/postinstall";
import { clientLibrary, clientModules } from "tswift/internal/native-library";
import { clear, STEPS } from "../../packages/tswift/scripts/regen-all";

const ROOT = join(import.meta.dir, "../../packages/tswift");

test("the package ships every script that generates its code", () => {
  const steps = STEPS.map(([script]) => script!);
  expect(steps.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
  steps.push("src/objc/declarations.c");
  expect(
    steps.filter((path) => !files.some((pattern) => new Bun.Glob(pattern).match(path))),
  ).toEqual([]);
});

test("what is imported by its name is shipped, or generated where it is installed", () => {
  const targets = Object.values(exports)
    .filter((target) => !target.startsWith("./generated/"))
    .map((target) =>
      target
        .slice(2)
        .replace("*", "**/*"),
    );
  const found = targets.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: ROOT })]);
  expect(found.length).toBeGreaterThan(80);
  expect(
    found.filter(
      (path) =>
        path !== "package.json" && !files.some((pattern) => new Bun.Glob(pattern).match(path)),
    ),
  ).toEqual([]);
});

test("package.json names no file that is not there", () => {
  // `build-dist.ts` copies it when the package is packed.
  expect(existsSync(join(ROOT, "../../README.md"))).toBe(true);
  const missing = (path: string): boolean =>
    [
      ...new Bun.Glob(
        path
          .replace(/^\.\//, "")
          .replace("/*.", "/**/*."),
      ).scanSync({ cwd: ROOT, dot: true }),
    ].length === 0;
  const ran = Object.values(scripts)
    .flatMap((command) => /bun run (\S+\.ts)/.exec(command)?.[1] ?? []);
  expect(ran.length).toBeGreaterThan(5);
  expect(
    [
      ...Object.values(bin),
      ...Object.values(exports),
      ...files.filter((path) => path !== "README.md"),
      ...ran,
    ].filter(missing),
  ).toEqual([]);
});

test("the package leaves out what is for working on this repository", () => {
  expect(
    ["CLAUDE.md", ".claude/rules/runtime.md", "tests/tsconfig.json", "docs/RELEASE.md"].filter(
      (path) => files.some((pattern) => new Bun.Glob(pattern).match(path)),
    ),
  ).toEqual([]);
});

test("the package ships what it has compiled, and every module's client library", async () => {
  const modules = (await Bun.file(clientModules())
    .json()) as string[];
  expect(modules).toContain("SwiftUI");
  const paths = [
    ...BUILT.map((name) => `src/trampoline/${name}`),
    ...modules.flatMap((m) =>
      (["dylib", "json"] as const).map((kind) => relative(ROOT, clientLibrary(m, kind))),
    ),
  ];
  expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
  expect(
    paths.filter((path) => !files.some((pattern) => new Bun.Glob(pattern).match(path))),
  ).toEqual([]);
});

test("an interrupted generation is not mistaken for a finished one", () => {
  const last = readFileSync(join(ROOT, STEPS.at(-1)![0]!), "utf8");
  expect(relative(join(ROOT, "generated"), GENERATED_SENTINEL)).toStartWith("api/");
  expect(last).toContain("renderDeclarations");
});

test("generating again keeps what the compiler said of C, which is for one SDK and says so", () => {
  const dir = mkdtempSync(join(tmpdir(), "tswift-generated-"));
  try {
    for (const made of ["_imported", "api", "objc"]) mkdirSync(join(dir, made));
    clear(dir);
    expect(readdirSync(dir)).toEqual(["_imported"]);
    rmSync(dir, { recursive: true });
    clear(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
