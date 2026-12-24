/**
 * Static analysis of the trampoline assembly files. Verifies two
 * invariants that ANY AAPCS64 / SysV ABI-compliant trampoline must
 * preserve:
 *
 *   1. Every function that writes to a callee-saved register must
 *      save that register on entry AND restore it on exit. Writing
 *      without restoring silently clobbers caller state and causes
 *      crashes somewhere else, later.
 *
 *   2. Every function that pushes a stack frame must pop the exact
 *      same number of bytes before `ret`. Pushing N bytes and popping
 *      M ≠ N leaves the caller's sp misaligned (stack leak or stack
 *      corruption).
 *
 * Runs on every platform (it's a pure text parse of the assembly
 * sources), not gated by process.arch — we want CI on x86_64 hosts
 * to still enforce the invariants.
 *
 * Only looks inside one function, and not at whether each register comes back
 * from where it was put: the calls in tests/runtime/swift-call.test.ts and
 * tests/integration/swift-abi-calls.test.ts would crash if it did not.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ── ARM64 parser ──────────────────────────────────────────────────────

type Arm64Function = {
  readonly name: string;
  readonly body: readonly string[];
};

// Strip `//` line comments and trailing whitespace so our regex matches
// aren't tripped up by a "// some text" tail on the same line.
function stripComment(line: string): string {
  const idx = line.indexOf("//");
  return (idx >= 0 ? line.slice(0, idx) : line).trimEnd();
}

// Extract function blocks: everything from `_name:` to the first `ret`
// at an equal-or-shallower indentation. We treat each top-level label
// (no leading whitespace, ends in `:`) as a function.
function parseArm64Functions(src: string): readonly Arm64Function[] {
  const lines = src.split("\n");
  const fns: Arm64Function[] = [];
  let current: { name: string; body: string[] } | null = null;

  for (const raw of lines) {
    const clean = stripComment(raw);
    // Function label: starts at col 0, matches `_name:`.
    const labelMatch = /^(_[A-Za-z_][A-Za-z0-9_]*):\s*$/.exec(clean);
    if (labelMatch) {
      if (current) fns.push({ name: current.name, body: current.body });
      current = { name: labelMatch[1], body: [] };
      continue;
    }
    if (!current) continue;
    // Terminate on `ret` (standalone, indented) — everything after
    // that line belongs to the next function or to padding.
    current.body.push(clean);
    if (/^\s+ret\s*$/.test(clean)) {
      fns.push({ name: current.name, body: current.body });
      current = null;
    }
  }
  if (current) fns.push({ name: current.name, body: current.body });
  return fns;
}

// Callee-saved integer registers per AAPCS64.
const ARM64_CALLEE_SAVED = [
  "x19",
  "x20",
  "x21",
  "x22",
  "x23",
  "x24",
  "x25",
  "x26",
  "x27",
  "x28",
] as const;

// Return the set of callee-saved registers that a function WRITES to
// via an explicit data-movement instruction. Only catches instructions
// that directly name a callee-saved register as a destination; does
// not track indirect clobbers through `blr` (those are the callee's
// problem).
function arm64CalleeSavedWrites(fn: Arm64Function): Set<string> {
  const written = new Set<string>();
  // Instructions we consider as "writing to Xn":
  //   mov xN, ...
  //   add xN, ...
  //   sub xN, ...
  //   ldr xN, ...
  //   adr xN, ...
  //   adrp xN, ...
  //   eor xN, ...
  //   orr xN, ...
  //   and xN, ...
  // `ldp xA, xB, ...` writes BOTH xA and xB — need to match both positions.
  // We treat the save prologue (stp ... [sp, #...]) itself as NOT a write
  // (stp STOREs, it doesn't MUTATE the register's value).
  const unaryDestRe =
    /^\s*(?:mov|add|sub|ldr|adr|adrp|eor|orr|and|madd|mul|lsl|lsr|asr|neg|mvn|sxtw|uxtw|sbfx|ubfx|bfi|extr)\s+(x\d+)/;
  const ldpRe = /^\s*ldp\s+(x\d+)\s*,\s*(x\d+|xzr)\s*,/;
  for (const rawLine of fn.body) {
    const line = stripLabelPrefix(rawLine);
    let m = unaryDestRe.exec(line);
    if (m) {
      if ((ARM64_CALLEE_SAVED as readonly string[]).includes(m[1])) {
        // Exclude the restore sequence: an ldp that matches a prior stp
        // is not a "write" in the AAPCS sense, it's a restore. But we
        // check symmetry separately, so it's fine to count restores here.
        // However — ldp on ENTRY before any use is definitely a save-
        // area load, not a write of fresh content. We filter below.
        if (!isRestoreInstruction(line)) {
          written.add(m[1]);
        }
      }
      continue;
    }
    m = ldpRe.exec(line);
    if (m) {
      if (!isRestoreInstruction(line)) {
        for (const dst of [m[1], m[2]]) {
          if ((ARM64_CALLEE_SAVED as readonly string[]).includes(dst)) {
            written.add(dst);
          }
        }
      }
      continue;
    }
  }
  return written;
}

// Strip a leading local label like `1:`, `6:`, `.Lexit:` so the
// instruction regexes below don't need to account for label prefixes.
// arm64 uses numeric local labels for local branches (`b.ne 1b`, etc.)
// and those labels often share a line with the instruction that follows.
function stripLabelPrefix(line: string): string {
  return line.replace(/^(\s*)(?:\d+|\.\w+):\s*/, "$1");
}

// An ldp is a "restore" if it reads from [sp, ...] — by convention this
// IS the epilogue side of a saved-frame slot. Any other ldp (e.g. reading
// from [x20, ...] to extract captured values) is a real write.
function isRestoreInstruction(line: string): boolean {
  const clean = stripLabelPrefix(line);
  // Strict match: `ldp xA, xB, [sp, ...]` or `ldp xA, xB, [sp], #N`.
  return /\bldp\s+\w+\s*,\s*\w+\s*,\s*\[sp(,|\])/.test(clean);
}

// Return the set of registers that are SAVED via an `stp` to [sp, ...]
// on entry. We look for `stp xA, xB, [sp, #-N]!` (the pre-decrement
// frame push) and any subsequent `stp xA, xB, [sp, #offset]` that
// happens before the first `blr`/`bl`/non-save instruction — the body.
function arm64SavedRegisters(fn: Arm64Function): Set<string> {
  const saved = new Set<string>();
  for (const rawLine of fn.body) {
    const line = stripLabelPrefix(rawLine);
    const m = /^\s*stp\s+(\w+)\s*,\s*(\w+)\s*,\s*\[sp/.exec(line);
    if (!m) continue;
    for (const reg of [m[1], m[2]]) {
      if ((ARM64_CALLEE_SAVED as readonly string[]).includes(reg)) {
        saved.add(reg);
      }
    }
  }
  return saved;
}

// Return the set of registers that are RESTORED via an `ldp` from [sp, ...]
// anywhere in the function.
function arm64RestoredRegisters(fn: Arm64Function): Set<string> {
  const restored = new Set<string>();
  for (const rawLine of fn.body) {
    const line = stripLabelPrefix(rawLine);
    if (!isRestoreInstruction(line)) continue;
    const m = /^\s*ldp\s+(\w+)\s*,\s*(\w+)\s*,/.exec(line);
    if (!m) continue;
    for (const reg of [m[1], m[2]]) {
      if ((ARM64_CALLEE_SAVED as readonly string[]).includes(reg)) {
        restored.add(reg);
      }
    }
  }
  return restored;
}

// Compute the NET change in sp across the function, treating every
// stack-manipulating instruction. The net must be 0 at `ret` for a
// properly-balanced frame. This catches both "pushed N popped M"
// asymmetries AND any extra `sub sp, sp, #K` / `add sp, sp, #K` that
// doesn't pair up.
//
// Instructions we track:
//   stp  Xa, Xb, [sp, #-N]!    →  sp -= N   (pre-decrement frame push)
//   ldp  Xa, Xb, [sp], #N      →  sp += N   (post-increment frame pop)
//   sub  sp, sp, #K            →  sp -= K
//   add  sp, sp, #K            →  sp += K
//
// Returns { push, pop } where push is the sum of all decrements and
// pop is the sum of all increments. A balanced function has push == pop.
function arm64FrameBalance(fn: Arm64Function): { push: number; pop: number } {
  let push = 0;
  let pop = 0;
  for (const rawLine of fn.body) {
    const line = stripLabelPrefix(rawLine);
    // Pre-decrement frame push: stp Xa, Xb, [sp, #-N]!
    let m = /^\s*stp\s+\w+\s*,\s*\w+\s*,\s*\[sp,\s*#-(\d+)\]!/.exec(line);
    if (m) {
      push += parseInt(m[1], 10);
      continue;
    }
    // Post-increment frame pop: ldp Xa, Xb, [sp], #N
    m = /^\s*ldp\s+\w+\s*,\s*\w+\s*,\s*\[sp\],\s*#(\d+)/.exec(line);
    if (m) {
      pop += parseInt(m[1], 10);
      continue;
    }
    // Explicit sp adjust: sub sp, sp, #K or sub sp, sp, #0xNN
    m = /^\s*sub\s+sp\s*,\s*sp\s*,\s*#(0x[0-9a-fA-F]+|\d+)/.exec(line);
    if (m) {
      push += parseInt(m[1], m[1].startsWith("0x") ? 16 : 10);
      continue;
    }
    m = /^\s*add\s+sp\s*,\s*sp\s*,\s*#(0x[0-9a-fA-F]+|\d+)/.exec(line);
    if (m) {
      pop += parseInt(m[1], m[1].startsWith("0x") ? 16 : 10);
      continue;
    }
  }
  return { push, pop };
}

// ── x86_64 parser ─────────────────────────────────────────────────────

type X64Function = Arm64Function; // same shape — name + body lines

function parseX64Functions(src: string): readonly X64Function[] {
  const lines = src.split("\n");
  const fns: X64Function[] = [];
  let current: { name: string; body: string[] } | null = null;
  for (const raw of lines) {
    // x86_64 source uses `//` for comments like arm64 — stripComment works.
    const clean = stripComment(raw);
    const labelMatch = /^(_[A-Za-z_][A-Za-z0-9_]*):\s*$/.exec(clean);
    if (labelMatch) {
      if (current) fns.push({ name: current.name, body: current.body });
      current = { name: labelMatch[1], body: [] };
      continue;
    }
    if (!current) continue;
    current.body.push(clean);
    if (/^\s+retq\s*$/.test(clean)) {
      fns.push({ name: current.name, body: current.body });
      current = null;
    }
  }
  if (current) fns.push({ name: current.name, body: current.body });
  return fns;
}

// x86_64 SysV callee-saved GPRs. NOTE: rbp is technically callee-saved
// too, but it's the frame pointer — every function touches it via
// `pushq %rbp` / `movq %rsp, %rbp` / `popq %rbp`, which is the save
// sequence. So we exclude rbp from the "must save before mutating" list.
// The `pushq %rbp` at the top of a function IS the save of rbp.
const X64_CALLEE_SAVED = ["%rbx", "%r12", "%r13", "%r14", "%r15"] as const;

// Writes to x86_64 callee-saved registers. Catches:
//   movq <src>, %rbx       (dest is second operand in AT&T syntax)
//   movq <src>, %r13
// Does NOT catch pushq/popq (those are save/restore, not a write of
// fresh content). Does NOT catch `xorq %rbx, %rbx` — include that too:
// it's a zeroing move.
function x64CalleeSavedWrites(fn: X64Function): Set<string> {
  const written = new Set<string>();
  for (const line of fn.body) {
    // AT&T syntax: operation source, destination. The destination is
    // the LAST comma-separated operand before end-of-line or comment.
    // We match: `movq <anything>, <%reg>` where <%reg> is a callee-saved.
    for (const reg of X64_CALLEE_SAVED) {
      // movq, xorq, addq, subq, leaq etc. writing to %reg.
      const re = new RegExp(`^\\s*(?:movq|xorq|addq|subq|orq|andq|leaq)\\b[^,]+,\\s*${reg}\\b`);
      if (re.test(line)) {
        // Ignore `popq %reg` since we match only two-operand insns above;
        // popq is single-operand and won't match.
        written.add(reg);
      }
    }
  }
  return written;
}

// Saved via `pushq %reg`.
function x64SavedRegisters(fn: X64Function): Set<string> {
  const saved = new Set<string>();
  for (const line of fn.body) {
    const m = /^\s*pushq\s+(%\w+)/.exec(line);
    if (m && (X64_CALLEE_SAVED as readonly string[]).includes(m[1])) {
      saved.add(m[1]);
    }
  }
  return saved;
}

// Restored via `popq %reg`.
function x64RestoredRegisters(fn: X64Function): Set<string> {
  const restored = new Set<string>();
  for (const line of fn.body) {
    const m = /^\s*popq\s+(%\w+)/.exec(line);
    if (m && (X64_CALLEE_SAVED as readonly string[]).includes(m[1])) {
      restored.add(m[1]);
    }
  }
  return restored;
}

// ── Tests ─────────────────────────────────────────────────────────────

const source = (arch: string): string =>
  ["swift_call", "objc_call"]
    .map((part) =>
      readFileSync(
        resolve(__dirname, `../../packages/tswift/src/trampoline/${part}_${arch}.s`),
        "utf8",
      ),
    )
    .join("\n");

/** Every function other code can call. */
const exported = (assembly: string): string[] =>
  [...assembly.matchAll(/^\.glob(?:a)?l (\w+)/gm)]
    .map((m) => m[1]!)
    .sort();

const ARM64_SRC = source("arm64");
const X64_SRC = source("x86_64");

/** Functions that end by going to another, which then has the registers and
 *  the stack: `_bs_async_enter` sets both for the async function it enters. */
const ENTERS = new Set(["_bs_async_enter"]);

describe("trampoline static analysis (arm64)", () => {
  const fns = parseArm64Functions(ARM64_SRC);
  const returning = fns.filter((f) => !ENTERS.has(f.name));

  test("parser finds every globally-exported function", () => {
    expect(
      fns
        .map((f) => f.name)
        .sort(),
    ).toEqual(exported(ARM64_SRC));
  });

  test("every callee-saved write has a matching save AND restore", () => {
    const violations: string[] = [];
    for (const fn of returning) {
      const writes = arm64CalleeSavedWrites(fn);
      if (writes.size === 0) continue;
      const saved = arm64SavedRegisters(fn);
      const restored = arm64RestoredRegisters(fn);
      for (const reg of writes) {
        if (!saved.has(reg)) {
          violations.push(
            `${fn.name}: writes ${reg} but has no \`stp ${reg}, ..., [sp, ...]\` save`,
          );
        }
        if (!restored.has(reg)) {
          violations.push(
            `${fn.name}: writes ${reg} but has no \`ldp ${reg}, ..., [sp, ...]\` restore`,
          );
        }
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `AAPCS64 callee-saved save/restore violations in the arm64 assembly:\n` +
          violations
            .map((v) => `  ${v}`)
            .join("\n"),
      );
    }
  });

  test("every function's net sp change is zero at ret", () => {
    const violations: string[] = [];
    for (const fn of returning) {
      // Sets the stack pointer back from the frame pointer instead.
      if (fn.body.some((line) => /^\s*mov\s+sp\s*,\s*x29\b/.test(line))) continue;
      const { push, pop } = arm64FrameBalance(fn);
      if (push === 0 && pop === 0) continue; // leaf fn, no frame
      if (push !== pop) {
        violations.push(
          `${fn.name}: sp imbalance — net push ${push} bytes vs pop ${pop} bytes (delta ${push - pop})`,
        );
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `Stack frame balance violations in the arm64 assembly:\n` +
          violations
            .map((v) => `  ${v}`)
            .join("\n"),
      );
    }
  });
});

describe("trampoline static analysis (x86_64)", () => {
  const fns = parseX64Functions(X64_SRC);
  const returning = fns.filter((f) => !ENTERS.has(f.name));

  test("parser finds every globally-exported function", () => {
    expect(
      fns
        .map((f) => f.name)
        .sort(),
    ).toEqual(exported(X64_SRC));
  });

  test("every callee-saved write has a matching pushq AND popq", () => {
    const violations: string[] = [];
    for (const fn of returning) {
      const writes = x64CalleeSavedWrites(fn);
      if (writes.size === 0) continue;
      const saved = x64SavedRegisters(fn);
      const restored = x64RestoredRegisters(fn);
      for (const reg of writes) {
        if (!saved.has(reg)) {
          violations.push(`${fn.name}: writes ${reg} but has no \`pushq ${reg}\``);
        }
        if (!restored.has(reg)) {
          violations.push(`${fn.name}: writes ${reg} but has no \`popq ${reg}\``);
        }
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `SysV callee-saved save/restore violations in the x86_64 assembly:\n` +
          violations
            .map((v) => `  ${v}`)
            .join("\n"),
      );
    }
  });

  test("every function's net rsp change is zero at ret", () => {
    // x86_64 stack accounting. We track:
    //   pushq <anything>           → rsp -= 8
    //   popq  <anything>            → rsp += 8
    //   subq  $N, %rsp              → rsp -= N
    //   addq  $N, %rsp              → rsp += N
    //
    // A balanced function has total push bytes == total pop bytes.
    const violations: string[] = [];
    for (const fn of returning) {
      // Sets the stack pointer back from the frame pointer instead.
      if (
        fn.body.some((line) =>
          /^\s*(?:leave|movq\s+%rbp\s*,\s*%rsp|leaq\s+\S+\(%rbp\)\s*,\s*%rsp)/.test(line),
        )
      )
        continue;
      let push = 0;
      let pop = 0;
      for (const line of fn.body) {
        if (/^\s*pushq\b/.test(line)) {
          push += 8;
          continue;
        }
        if (/^\s*popq\b/.test(line)) {
          pop += 8;
          continue;
        }
        let m = /^\s*subq\s+\$(0x[0-9a-fA-F]+|\d+)\s*,\s*%rsp\b/.exec(line);
        if (m) {
          push += parseInt(m[1], m[1].startsWith("0x") ? 16 : 10);
          continue;
        }
        m = /^\s*addq\s+\$(0x[0-9a-fA-F]+|\d+)\s*,\s*%rsp\b/.exec(line);
        if (m) {
          pop += parseInt(m[1], m[1].startsWith("0x") ? 16 : 10);
          continue;
        }
      }
      if (push !== pop) {
        violations.push(
          `${fn.name}: rsp imbalance — net push ${push} bytes vs pop ${pop} bytes (delta ${push - pop})`,
        );
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `Stack frame balance violations in the x86_64 assembly:\n` +
          violations
            .map((v) => `  ${v}`)
            .join("\n"),
      );
    }
  });
});
