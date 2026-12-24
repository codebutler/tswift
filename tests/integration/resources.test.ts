/** Images and strings that are in a bundle, drawn by SwiftUI. */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImageResource } from "tswift/DeveloperToolsSupport";
import { Image, Text } from "tswift/SwiftUI";
import { NSBundle } from "tswift/objc/Foundation/NSBundle";
import { type Mounted, mounted } from "../helpers/mounted";

describe("an image of a compiled asset catalog", () => {
  const path = join(mkdtempSync(join(tmpdir(), "tswift-assets-")), "Assets.bundle");
  const built = Bun.spawnSync([process.execPath, "tests/assets/build.ts", path]);
  const bundle = NSBundle.alloc()
    .initWithPath(path)!;

  const shown = (name: string): Mounted =>
    mounted(Image(ImageResource({ name, bundle })), { width: 16, height: 16 });

  // `swatch.png` is 16 by 16 of (51, 136, 221).
  test("is drawn, and a name that is not in it is not", () => {
    expect(built.exitCode, built.stderr.toString()).toBe(0);
    const swatch = shown("Swatch");
    expect(swatch.view.fittingSize.width).toBe(16);
    // To and from the display's colors, a component can be one off.
    const color = swatch.color(8, 8);
    for (const [i, component] of [51, 136, 221, 255].entries())
      expect(Math.abs(color[i]! - component)).toBeLessThanOrEqual(1);
    swatch.close();
    const missing = shown("NoSuchAsset");
    expect(missing.view.fittingSize.width).toBe(0);
    missing.close();
  });
});

describe("a localized string", () => {
  test("is what the table in the bundle has for the key", () => {
    const root = mkdtempSync(join(tmpdir(), "tswift-strings-"));
    mkdirSync(join(root, "en.lproj"));
    writeFileSync(
      join(root, "en.lproj", "Greetings.strings"),
      `"greeting" = "Hola, mundo entero, y buenas tardes a todos!";\n`,
    );
    writeFileSync(
      join(root, "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>dev.tswift.strings</string>
      <key>CFBundleDevelopmentRegion</key><string>en</string></dict></plist>`,
    );
    const bundle = NSBundle.alloc()
      .initWithPath(root)!;

    const width = (text: Text): number => {
      const shown = mounted(text);
      const size = shown.view.fittingSize;
      shown.close();
      return size.width;
    };
    const localized = width(Text("greeting", { tableName: "Greetings", bundle }));
    expect(localized).toBe(
      width(Text({ verbatim: "Hola, mundo entero, y buenas tardes a todos!" })),
    );
    expect(localized).not.toBe(width(Text({ verbatim: "greeting" })));
  });
});
