#!/usr/bin/env bun
/**
 * Generate the code twice and compare: from the same SDK it must be the same,
 * or no change in it means anything.
 *
 *   bun run scripts/check-codegen-determinism.ts
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const GENERATED = join(ROOT, "generated");

function filesUnder(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries.sort()) {
    const full = join(dir, e);
    const st = statSync(full);
    if (st.isDirectory()) filesUnder(full, out);
    else if (e.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Per-file hashes, so a mismatch can name the file rather than just differ. */
function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of filesUnder(GENERATED)) {
    out.set(
      f.slice(ROOT.length),
      createHash("sha256")
        .update(readFileSync(f))
        .digest("hex"),
    );
  }
  return out;
}

function regenerate(): void {
  const r = Bun.spawnSync([process.execPath, "run", "scripts/regen-all.ts"], { cwd: ROOT });
  if (r.exitCode !== 0) {
    console.error(r.stdout.toString());
    console.error(r.stderr.toString());
    throw new Error(`codegen failed with exit ${r.exitCode}`);
  }
}

regenerate();
const first = snapshot();
regenerate();
const second = snapshot();

const problems: string[] = [];
for (const [file, hash] of first) {
  const other = second.get(file);
  if (other === undefined) problems.push(`${file}: present in run 1, absent in run 2`);
  else if (other !== hash) problems.push(`${file}: content differs between runs`);
}
for (const file of second.keys()) {
  if (!first.has(file)) problems.push(`${file}: absent in run 1, present in run 2`);
}

if (problems.length > 0) {
  console.error(`codegen is NOT deterministic — ${problems.length} file(s) differ:`);
  for (const p of problems.slice(0, 20)) console.error(`  ${p}`);
  if (problems.length > 20) console.error(`  …and ${problems.length - 20} more`);
  process.exit(1);
}

console.log(`codegen is deterministic across two runs (${first.size} files compared)`);
