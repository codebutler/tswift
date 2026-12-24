import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageApp } from "@tswift/package-app";

const dir = mkdtempSync(join(tmpdir(), "package-app-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (...cmd: string[]): string => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(cmd, { cwd: "/", env: { HOME: dir } });
  if (exitCode !== 0) throw new Error(`${cmd[0]} exited with ${exitCode}: ${stderr.toString()}`);
  return stdout.toString() + stderr.toString();
};

test("an app is self-contained, signed, and linked as if with the current SDK", async () => {
  const src = join(import.meta.dir, "../../packages/tswift/src");
  const entry = join(dir, "main.ts");
  writeFileSync(
    entry,
    `
import { String as SwiftString } from ${JSON.stringify(join(src, "../generated/api/Swift"))};
import { localized } from ${JSON.stringify(join(src, "swiftui/localized"))};
import { objc } from ${JSON.stringify(join(src, "objc"))};
import { Text } from ${JSON.stringify(join(src, "../generated/api/SwiftUI"))};
import { View } from ${JSON.stringify(join(src, "swiftui/view"))};
import { toSwiftValue } from ${JSON.stringify(join(src, "value"))};
import { Recipe } from ${JSON.stringify(join(import.meta.dir, "../fixtures/generated/testownlibrary"))};
class Hello extends View { body() { return Text("hello"); } }
const bundle = objc.NSBundle.mainBundle;
console.log(toSwiftValue(new Hello()).typeName, String(bundle.bundleIdentifier.UTF8String), SwiftString({ localized: localized\`greeting\` }), Recipe({ id: 1, title: "Soup" }).servings);
`,
  );
  const strings = join(dir, "resources/en.lproj/Localizable.strings");
  await Bun.write(strings, `"greeting" = "good morning";`);
  const app = await packageApp({
    entry,
    name: "Hello World",
    identifier: "com.example.hello",
    out: join(dir, "out"),
    resources: join(dir, "resources"),
    libraries: ["libtest-own-library.dylib", "generated/testownlibrary.client.dylib"].map((l) =>
      join(import.meta.dir, "../fixtures", l),
    ),
    info: { NSLocationWhenInUseUsageDescription: "to say hello" },
  });
  expect(app).toBe(join(dir, "out/Hello World.app"));

  const executable = join(app, "Contents/MacOS/Hello World");
  expect(run(executable).trim()).toBe("BSView<BSObjects> com.example.hello good morning 4");
  run("/usr/bin/codesign", "--verify", "--strict", "--deep", app);
  const sdk = run("/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version").trim();
  expect(run("/usr/bin/xcrun", "vtool", "-show-build", executable)).toContain(`sdk ${sdk}`);
  expect(
    run(
      "/usr/bin/plutil",
      "-extract",
      "NSLocationWhenInUseUsageDescription",
      "raw",
      join(app, "Contents/Info.plist"),
    ).trim(),
  ).toBe("to say hello");
  expect(existsSync(join(app, "Contents/Frameworks/libtrampoline.dylib"))).toBe(true);
}, 60_000);

test("a program with a type error is not made into an app", async () => {
  const entry = join(dir, "wrong.ts");
  writeFileSync(entry, 'const n: number = "text";\nconsole.log(n);\n');
  const made = packageApp({
    entry,
    name: "Wrong",
    identifier: "com.example.wrong",
    out: join(dir, "out"),
  });
  await expect(made).rejects.toThrow("TS2322");
  expect(existsSync(join(dir, "out/Wrong.app"))).toBe(false);
}, 60_000);

// Whoever can write where an app is started from must not get to run code in it.
test("an app reads no .env and no bunfig.toml from where it is started", async () => {
  const entry = join(dir, "settings.ts");
  writeFileSync(entry, 'console.log(process.env.FROM_DOTENV ?? "nothing");\n');
  const app = await packageApp({
    entry,
    name: "Settings",
    identifier: "com.example.settings",
    out: join(dir, "out"),
  });
  const elsewhere = mkdtempSync(join(dir, "elsewhere-"));
  writeFileSync(join(elsewhere, ".env"), "FROM_DOTENV=read\n");
  writeFileSync(join(elsewhere, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
  writeFileSync(join(elsewhere, "preload.ts"), 'console.log("preloaded");\n');
  const { stdout, stderr } = Bun.spawnSync([join(app, "Contents/MacOS/Settings")], {
    cwd: elsewhere,
    env: { HOME: dir },
  });
  expect(stdout.toString() + stderr.toString()).toBe("nothing\n");
}, 60_000);
