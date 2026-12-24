/**
 * Find the test files that crash once their finalizers run.
 *
 *   bun run tests/finalizer-drain-scan.ts [tests/runtime]
 *
 * A test that destroys a value twice, once itself and once through the
 * finalizer of a `SwiftValue`, does not crash while it runs. Finalizers are
 * deferred, so whichever file is next does. Here each file has a process of its
 * own, which `tests/zzz-drain.test.ts` ends by collecting garbage.
 */
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";

const root = process.argv[2] ?? "tests";
const files = [...new Glob("**/*.test.ts").scanSync(root)]
  .map((f) => join(root, f))
  .sort();
const waiting = [...files];
let crashed = 0;

async function work(): Promise<void> {
  for (let file = waiting.shift(); file !== undefined; file = waiting.shift()) {
    const run = Bun.spawn([process.execPath, "test", file, "tests/zzz-drain.test.ts"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    const code = await run.exited;
    // 1 is a test that failed, which running the tests says too.
    if (run.signalCode === null && code <= 1) continue;
    crashed++;
    console.log(`${run.signalCode ?? code}\t${file}`);
  }
}

await Promise.all(Array.from({ length: Math.ceil(availableParallelism() / 2) }, work));
console.log(`${files.length} files, ${crashed} crashed`);
process.exit(crashed > 0 ? 1 : 0);
