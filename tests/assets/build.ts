#!/usr/bin/env bun
/**
 * Compile the example asset catalog into a loadable bundle.
 *
 *   bun run tests/assets/build.ts [bundle]
 *
 * `ImageResource(name:bundle:)` needs a compiled `Assets.car` inside a real
 * bundle — an `.xcassets` directory on disk is source, not something the
 * runtime can read. Apple's `actool` does the compiling.
 *
 * Output is a build artifact and gitignored, like every other compiled asset
 * in this repo.
 */
import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = import.meta.dir;
const CATALOG = join(ROOT, "TSwift.xcassets");
const BUNDLE = resolve(process.argv[2] ?? join(ROOT, "TSwiftAssets.bundle"));
const RESOURCES = join(BUNDLE, "Contents", "Resources");

if (!existsSync(CATALOG)) {
  console.error(`no asset catalog at ${CATALOG}`);
  process.exit(1);
}

rmSync(BUNDLE, { recursive: true, force: true });
mkdirSync(RESOURCES, { recursive: true });

// A bundle needs an Info.plist with an identifier before NSBundle will load it.
writeFileSync(
  join(BUNDLE, "Contents", "Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>dev.tswift.assets</string>
  <key>CFBundleName</key><string>TSwiftAssets</string>
  <key>CFBundlePackageType</key><string>BNDL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
</dict>
</plist>
`,
);

const partialPlist = join(BUNDLE, ".actool-partial.plist");
const r = Bun.spawnSync([
  "xcrun",
  "actool",
  "--compile",
  RESOURCES,
  "--platform",
  "macosx",
  "--minimum-deployment-target",
  "14.0",
  "--output-partial-info-plist",
  partialPlist,
  "--errors",
  "--warnings",
  CATALOG,
]);
if (r.exitCode !== 0) {
  console.error(r.stdout.toString());
  console.error(r.stderr.toString());
  process.exit(1);
}
rmSync(partialPlist, { force: true });

const car = join(RESOURCES, "Assets.car");
if (!existsSync(car)) {
  console.error(`actool reported success but produced no Assets.car in ${RESOURCES}`);
  process.exit(1);
}
console.log(`compiled ${CATALOG} -> ${car}`);
