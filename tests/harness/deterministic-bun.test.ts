/**
 * Whatever starts another bun must start this one, `process.execPath`. The one
 * that "bun" finds in PATH can be another version.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("../..", import.meta.url).pathname;
const SCANNED_DIRS = ["tests", "packages", "examples", "benchmarks"];

function collectTypeScriptFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "generated") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectTypeScriptFiles(full, out);
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

describe("deterministic Bun executable in subprocess spawns", () => {
  test('no source file spawns the PATH-resolved literal "bun"', () => {
    const offenders: string[] = [];

    for (const dirName of SCANNED_DIRS) {
      for (const file of collectTypeScriptFiles(join(ROOT, dirName))) {
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, index) => {
          // `import ... from "bun"` is a module specifier, not a command.
          if (/\bfrom\s+"bun"/.test(line)) return;
          if (/"bun"\s*,/.test(line)) {
            offenders.push(`${file.slice(ROOT.length)}:${index + 1}: ${line.trim()}`);
          }
        });
      }
    }

    expect(offenders).toEqual([]);
  });
});
