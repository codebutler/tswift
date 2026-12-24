#!/usr/bin/env bun
/**
 * Make a self-contained, signed macOS app from a TypeScript entry point.
 *
 *   bun run package src/main.ts --name "My App" --id com.example.my-app \
 *     [--out dist] [--version 1.0] [--icon MyIcon.icns] [--resources dir] [--library libKit.dylib …]
 *
 * The program is compiled ahead of time, which takes Bun 1.5 and is refused for a
 * type error.
 *
 * Everything in the resources directory goes into Contents/Resources: a compiled
 * asset catalog (`Assets.car`), `en.lproj/Localizable.strings` and so on, which
 * SwiftUI then finds as in any app.
 */
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  clientLibrary,
  clientModules,
  NATIVE_LIBRARIES,
  nativeLibrary,
} from "tswift/internal/native-library";

export interface AppOptions {
  readonly entry: string;
  /** What the app, and its executable, are called. */
  readonly name: string;
  readonly identifier: string;
  /** The directory to put `<name>.app` in. */
  readonly out: string;
  readonly version?: string;
  readonly icon?: string;
  readonly resources?: string;
  /** The Swift libraries it uses that are not Apple's, with the client library
   *  beside what `tswift` made of each. */
  readonly libraries?: readonly string[];
  /** More of `Info.plist`, or other values for what is in it already. */
  readonly info?: Readonly<Record<string, unknown>>;
}

/** Run a tool; an error has everything it printed. */
export async function tool(...cmd: string[]): Promise<string> {
  const child = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if ((await child.exited) !== 0)
    throw new Error(`${cmd.slice(0, 3).join(" ")} failed:\n${stdout}${stderr}`);
  return stdout;
}

/**
 * A copy of this bun that says it was linked with the current SDK.
 *
 * AppKit and SwiftUI look at what SDK an executable was linked with, and behave
 * as they did then. An app Xcode builds gets the current design and layout; one
 * running in an older bun would not.
 */
async function currentBun(out: string): Promise<void> {
  const build = await tool("/usr/bin/xcrun", "vtool", "-show-build", process.execPath);
  const oldest = /minos ([\d.]+)/.exec(build)?.[1];
  if (oldest === undefined)
    throw new Error(`cannot tell what macOS ${process.execPath} needs:\n${build}`);
  const sdk = (await tool("/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version")).trim();
  await tool(
    "/usr/bin/xcrun",
    "vtool",
    "-set-build-version",
    "macos",
    oldest,
    sdk,
    "-replace",
    "-output",
    out,
    process.execPath,
  );
  await tool("/usr/bin/codesign", "--force", "--sign", "-", out);
}

/** Make the app; the result is where it is. One that is there is replaced. */
export async function packageApp(options: AppOptions): Promise<string> {
  const {
    entry,
    name,
    identifier,
    out,
    version = "1.0",
    icon,
    resources,
    libraries: own = [],
    info,
  } = options;
  const app = join(resolve(out), `${name}.app`);
  const contents = join(app, "Contents");
  const work = mkdtempSync(join(tmpdir(), "tswift-app-"));
  try {
    rmSync(app, { recursive: true, force: true });
    for (const dir of ["MacOS", "Frameworks", "Resources"])
      mkdirSync(join(contents, dir), { recursive: true });

    const bun = join(work, "bun");
    await currentBun(bun);
    const executable = join(contents, "MacOS", name);
    await tool(
      process.execPath,
      "build",
      "--compile",
      "--aot",
      `--compile-executable-path=${bun}`,
      `--outfile=${executable}`,
      resolve(entry),
    );
    chmodSync(executable, 0o755);

    const modules = (await Bun.file(clientModules())
      .json()) as string[];
    const libraries = [
      ...NATIVE_LIBRARIES.map((library) => ({
        from: nativeLibrary(library),
        to: library as string,
      })),
      ...modules.map((module) => ({ from: clientLibrary(module), to: `client/${module}.dylib` })),
      ...own.map((library) => ({ from: library, to: basename(library) })),
    ].map(({ from, to }) => {
      const path = join(contents, "Frameworks", to);
      cpSync(from, path);
      return path;
    });
    if (resources) cpSync(resources, join(contents, "Resources"), { recursive: true });
    if (icon) cpSync(icon, join(contents, "Resources", basename(icon)));

    const plist = join(work, "Info.json");
    await Bun.write(
      plist,
      JSON.stringify({
        CFBundleDevelopmentRegion: "en",
        CFBundleDisplayName: name,
        CFBundleExecutable: name,
        ...(icon && { CFBundleIconFile: basename(icon, extname(icon)) }),
        CFBundleIdentifier: identifier,
        CFBundleInfoDictionaryVersion: "6.0",
        CFBundleName: name,
        CFBundlePackageType: "APPL",
        CFBundleShortVersionString: version,
        CFBundleVersion: "1",
        NSHighResolutionCapable: true,
        NSPrincipalClass: "NSApplication",
        ...info,
      }),
    );
    await tool("/usr/bin/plutil", "-convert", "xml1", "-o", join(contents, "Info.plist"), plist);

    for (const code of [...libraries, app])
      await tool("/usr/bin/codesign", "--force", "--sign", "-", code);
    return app;
  } catch (e) {
    rmSync(app, { recursive: true, force: true });
    throw e;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: "string" },
      id: { type: "string" },
      out: { type: "string", default: "dist" },
      version: { type: "string" },
      icon: { type: "string" },
      resources: { type: "string" },
      library: { type: "string", multiple: true },
    },
  });
  const { name, id, out, version, icon, resources, library } = values;
  if (positionals.length !== 1 || !name || !id) {
    console.error(
      "usage: bun run package <entry.ts> --name <name> --id <bundle id> [--out dist] [--version 1.0] [--icon file.icns] [--resources dir] [--library libKit.dylib …]",
    );
    process.exit(1);
  }
  console.log(
    await packageApp({
      entry: positionals[0]!,
      name,
      identifier: id,
      out,
      version,
      icon,
      resources,
      libraries: library,
    }),
  );
}
