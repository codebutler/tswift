/** How the packages of this repository reach each other: by name, as anybody
 *  who installs one does. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { workspaces } from "../../package.json";

const ROOT = join(import.meta.dir, "../..");
const PACKAGES = workspaces.flatMap((pattern) =>
  [...new Bun.Glob(`${pattern}/package.json`).scanSync(ROOT)]
    .filter((path) => !path.includes("node_modules"))
    .map((path) => dirname(path)),
);

/** What is in git of a folder, or would be. */
function filesOf(folder: string): string[] {
  const { stdout } = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", folder],
    { cwd: ROOT },
  );
  return (
    stdout
      .toString()
      .split("\0")
      .filter(Boolean)
  );
}

/** Each import of each TypeScript file of a package that is in git. */
function imports(folder: string): { file: string; path: string }[] {
  return (
    filesOf(folder)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => {
        const source = readFileSync(join(ROOT, file), "utf8");
        // Types too, which only their text shows.
        return [...source.matchAll(/^(?:import|export|\}) .*?from "([^"]+)";/gm)].map(
          ([, path]) => ({ file, path: path! }),
        );
      })
  );
}

test("every folder of packages, and every example, is a package", () => {
  for (const parent of ["packages", "examples"]) {
    const folders = [
      ...new Set(
        filesOf(parent).map((file) =>
          file
            .split("/")
            .slice(0, 2)
            .join("/"),
        ),
      ),
    ];
    expect(folders.length).toBeGreaterThan(1);
    expect(folders.filter((folder) => !PACKAGES.includes(folder))).toEqual([]);
  }
});

test("an example imports nothing by a relative path", () => {
  const all = PACKAGES.filter((folder) => folder.startsWith("examples/"))
    .flatMap(imports);
  expect(all.length).toBeGreaterThan(200);
  expect(all.filter(({ path }) => path.startsWith("."))).toEqual([]);
});

test("a package imports another one by its name", () => {
  const outside = PACKAGES.flatMap((folder) =>
    imports(folder).filter(
      ({ file, path }) =>
        path.startsWith(".") &&
        relative(join(ROOT, folder), resolve(ROOT, dirname(file), path)).startsWith(".."),
    ),
  );
  // What the package runs when it is installed is not for importing, and that
  // test looks at the package's own files.
  expect(
    outside.filter(
      ({ file, path }) =>
        !(file === "tests/codegen/package-files.test.ts" && path.includes("/scripts/")) &&
        !path.endsWith("/package.json"),
    ),
  ).toEqual([]);
});

test("an example imports only what is for apps", () => {
  const internal = PACKAGES.filter((folder) => folder.startsWith("examples/"))
    .flatMap(imports)
    .filter(({ path }) => /^tswift\/(internal|generated)\//.test(path));
  expect(internal).toEqual([]);
});

test("a framework of Objective-C can be imported whole, or one class of it", async () => {
  const whole = await import("tswift/objc/CoreLocation");
  const { CLLocation } = await import("tswift/objc/CoreLocation/CLLocation");
  expect(whole.CLLocation).toBe(CLLocation);
});

test("nothing for apps can be imported from two places", async () => {
  const general = Object.keys(await import("tswift"));
  expect(general).toContain("keyPath");
  const swiftui = new Set(Object.keys(await import("tswift/SwiftUI")));
  expect(general.filter((name) => swiftui.has(name))).toEqual([]);
});
