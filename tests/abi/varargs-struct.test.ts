/**
 * Struct arguments to a variadic Objective-C call.
 *
 * No SDK method takes a struct variadic, so nothing in the frameworks can
 * exercise this. The harness supplies variadic callees that read their
 * arguments back with `va_arg`, which is the only way to know the bytes landed
 * where the ABI says rather than merely that the call returned.
 */
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { developerTool } from "tswift/internal/codegen/developer-tools";
import { getActiveSDKPath } from "tswift/internal/codegen/sdk";

const isArm64Mac = process.platform === "darwin" && process.arch === "arm64";
const SOURCE = "tests/abi/native/varargs_struct_check.c";
const ASM = "packages/tswift/src/trampoline/objc_call_arm64.s";

describe.if(isArm64Mac)("variadic struct arguments", () => {
  test("scalars and a by-value struct all reach a va_arg-reading callee", () => {
    const binary = join(tmpdir(), `tswift-varargs-${process.pid}`);
    const build = Bun.spawnSync({
      cmd: [
        developerTool("clang"),
        "-isysroot",
        getActiveSDKPath(),
        "-arch",
        "arm64",
        "-o",
        binary,
        SOURCE,
        ASM,
      ],
      stderr: "pipe",
    });
    expect(new TextDecoder().decode(build.stderr)).not.toContain("error:");
    expect(build.exitCode).toBe(0);

    const run = Bun.spawnSync({ cmd: [binary], stdout: "pipe" });
    const out = new TextDecoder().decode(run.stdout);
    // Each case reports its own line, so a regression names which one.
    expect(out).not.toContain("FAIL");
    for (const c of ["no variadics", "one int variadic", "struct variadic"]) {
      expect(out).toContain(c);
    }
    expect(run.exitCode).toBe(0);
  }, 120_000);
});
