#!/usr/bin/env bun
/**
 * Make Landmarks.app from this port and Apple's sample.
 *
 *   bun run examples/landmarks/build.ts ~/Downloads/LandmarksBuildingAnAppWithLiquidGlass.zip [--out dist]
 *
 * The code is here. The photographs, icon and translations are not: the
 * sample's licence does not let others pass the photographs on (LICENSE.txt).
 * They come from your own copy, the zip or the folder in it:
 * https://developer.apple.com/documentation/swiftui/landmarks-building-an-app-with-liquid-glass
 */
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { packageApp, tool } from "@tswift/package-app";

const ICON = "Landmarks App Icon";
const OLDEST_MACOS = "27.0";

/** Compile the sample's asset catalog, icon and translations, as Xcode does. */
async function compileResources(sample: string, work: string): Promise<string> {
  const found = readdirSync(sample, { recursive: true, encoding: "utf8" }).filter(
    (path) => path.endsWith("Resources/Assets.xcassets") && !path.startsWith("__MACOSX"),
  );
  if (found.length !== 1)
    throw new Error(
      `${sample} is not Apple's Landmarks sample: it has ${found.length} Resources/Assets.xcassets`,
    );
  const from = resolve(sample, found[0]!, "..");
  const to = join(work, "resources");
  mkdirSync(to);
  await tool(
    "/usr/bin/xcrun",
    "actool",
    join(from, "Assets.xcassets"),
    join(from, `${ICON}.icon`),
    "--compile",
    to,
    "--platform",
    "macosx",
    "--target-device",
    "mac",
    "--minimum-deployment-target",
    OLDEST_MACOS,
    "--app-icon",
    ICON,
    "--accent-color",
    "AccentColor",
    "--output-partial-info-plist",
    join(work, "assets.plist"),
    "--errors",
  );
  for (const file of readdirSync(from).filter((name) => name.endsWith(".xcstrings"))) {
    await tool(
      "/usr/bin/xcrun",
      "xcstringstool",
      "compile",
      join(from, file),
      "--output-directory",
      to,
    );
  }
  // Xcode names the catalog for Info.plist after the target; the system looks
  // for this name.
  for (const file of readdirSync(to, { recursive: true, encoding: "utf8" }).filter((path) =>
    path.endsWith("/Landmarks-InfoPlist.strings"),
  )) {
    renameSync(join(to, file), join(to, file, "../InfoPlist.strings"));
  }
  return to;
}

const {
  values: { out },
  positionals: [sample],
} = parseArgs({ allowPositionals: true, options: { out: { type: "string", default: "dist" } } });
if (sample === undefined) {
  console.error(
    "usage: bun run examples/landmarks/build.ts <Apple's sample, the zip or its folder> [--out dist]",
  );
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "landmarks-"));
try {
  let folder = resolve(sample);
  if (statSync(folder).isFile()) {
    folder = join(work, "sample");
    await tool("/usr/bin/ditto", "-x", "-k", resolve(sample), folder);
  }
  console.log(
    await packageApp({
      entry: join(import.meta.dir, "LandmarksApp.ts"),
      name: "Landmarks",
      identifier: "com.example.apple-samplecode.Landmarks",
      out,
      resources: await compileResources(folder, work),
      // What the sample's project and catalogs say.
      info: {
        CFBundleIconFile: ICON,
        CFBundleIconName: ICON,
        LSMinimumSystemVersion: OLDEST_MACOS,
        NSAccentColorName: "AccentColor",
        NSLocationWhenInUseUsageDescription:
          "Landmarks uses your location to show where you are on the map relative to other landmarks.",
      },
    }),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
