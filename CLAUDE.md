# tswift — Agent Instructions

## What This Project Is

SwiftUI apps in TypeScript: Apple's Swift and Objective-C libraries, called from Bun through FFI. No Swift compiler where an app runs. What there is to call, and how, is generated from the SDK by asking Apple's compilers; a small prebuilt library bridges the calling conventions.

`examples/landmarks` is Apple's Landmarks sample, ported view for view; `examples/todo` is the short one.

## Core Principle

**Apps and API calls are TypeScript, and call Apple's libraries directly.** The point of this project is to call Swift/ObjC APIs from pure TypeScript via FFI. Compiled Swift is allowed in exactly three places, all in `packages/tswift/src/trampoline/` and all shipped prebuilt:

- **Runtime helpers** in `libtrampoline.dylib` (`bs_standard_library.swift`, `bs_callback_context.swift`, `bs_task_executor.swift`): framework-independent.
- **Generic SwiftUI adapters** in `libswiftui_adapters.dylib` (`swiftui_adapters.swift`): the types SwiftUI itself calls into, such as a `View` or observable storage. Each holds an id and asks TypeScript for everything else.
- **The client library** in `client/<Module>.dylib`: what Apple's libraries do not contain, because Swift compiles it into each caller. That is functions with no symbol (`@_alwaysEmitIntoClient`), default arguments, key paths, and the metadata of C's types. All of it is GENERATED from the SDK's interfaces by `packages/tswift/scripts/build-client-library.ts`, one function for each. Never write one by hand, and never generate one for a function that has a symbol.

One more program is compiled, for generating code only, and never shipped or run by an app: `objc/declarations.c` asks Clang (`libclang`) what the SDK's Objective-C headers declare. `objc/declarations.ts` builds it each time.

A Swift adapter must be a type the framework CALLS, and must serve every app. Never add one for a particular component, a particular app, or an API TypeScript can call itself.

Do NOT write `@_cdecl` Swift wrappers for framework APIs, and do NOT read or evaluate Swift source or C headers in TypeScript: Apple's compilers say what a declaration means, and what only the compiler can turn into code belongs in the client library. `tests/codegen/generator-imports.test.ts` lists every file of the generators that has a regular expression, and what it matches.

## Engineering principles

1. **Autogen over explicit lists.** Never maintain a hand-coded list of types, type-kinds, protocol names, or ABI shapes when the compiler or the runtime can say. Hard-coded tables rot. If you need a table, generate it with `bun run codegen`.

2. **General solutions over edge-case patches.** When you encounter a new pattern (a new ABI convention, a new kind of parameter), build the general mechanism that handles the whole family — don't add a one-off `if (typeName === "Foo")` branch. Every special case is technical debt that blocks the next 10 types in the same family.

3. **Zero `as unknown as` outside Proxy returns.** The ONLY legitimate use of `as unknown as` is Proxy return casts where TypeScript genuinely cannot see the synthesized fields (documented in the "Strict typing" section below). Everywhere else, find the precise type. If you can't, the API boundary is wrong — fix the boundary, don't cast through `unknown`.

4. **Runtime introspection over static assumptions.** Use `dlsym`, VWT queries, metadata accessors, and `swift_conformsToProtocol` to discover ABI facts at runtime. Don't assume a type's kind, size, or conformance from its name — the runtime is authoritative.

5. **Parallel agents must use worktree isolation for overlapping files.** When spawning multiple agents that touch `packages/tswift/src/codegen/` or `packages/tswift/src/runtime/`, use `isolation: "worktree"` on the Agent tool call — otherwise concurrent edits silently overwrite each other. Agents writing only new files don't need it.

6. **Never add feature flags or backwards-compat adapters.** This is a young, unreleased project with no external consumers — every code path is fair game to delete or replace outright. When you change a behavior, change it for everyone. Do NOT add an env-var gate, do NOT keep a "legacy" branch alongside the new one, do NOT preserve a deprecated method "in case anyone is using it." If the new path is right, delete the old one in the same commit.

7. **No scaffolding, no stubs, no placeholders.** Examples and demos must do the real thing. If you can't actually wire up the feature, do NOT ship a placeholder. Either it works end-to-end or the file does not exist. Half-built is worse than absent. **Never describe work as "scaffolded," "partially wired," or "structurally complete."**

8. **No shortcuts, no skip-lists, no caps, no deferred work.** Every piece of in-scope work must be done 100% correctly the first time. Specifically forbidden:
    - **Skip-lists by name.** If something is in scope, every member is in scope. The only legitimate filters are runtime-introspectable ABI facts.
    - **Caps by count.** "First 500 selectors per class" / "top 50 frameworks" — no. Enumerate everything the runtime exposes.
    - **Stub implementations and TODO placeholders.**
    - **"Phase N is scaffolding for phase N+1."** Every phase produces working, tested behavior.
    - **Deferring required work to "a follow-up plan / separate task / future sprint."** The only legitimate deferrals are genuine architectural orthogonality.
    - **Pre-decided defaults for ambiguous decisions.** When a plan or the user leaves a decision open, surface it explicitly.
    - **Heuristics, name-based guesses, "works in practice" justifications.** Use the documented ABI rule, the runtime-introspectable fact, or the compiler's answer.
    - **"Acceptable; add later if needed."** No it isn't.

   Any work that is genuinely skipped MUST be documented in the commit message AND in the relevant CLAUDE.md section, with the precise reason, the user-visible consequence, and the path to do it correctly.

## Strict typing — zero `any`, zero tsc errors

This codebase is `strict: true` TypeScript with `no-explicit-any` enforced by `bun lint`. The bar is:

- `bun run typecheck` — must report **0 errors**
- `bun lint` — must report **0 errors**, `no-explicit-any` among them (warnings like `no-non-null-assertion` are OK)
- `bun fmt --check` — must find nothing to change; `bun fmt` changes it

When introducing new code, follow these patterns instead of reaching for `any`:

- **`CFunction`** is a function, not a class: `CFunction({ ptr: Number(address) as Pointer, args: [...], returns: ... })`. bun never frees one, so keep one for each address and signature; never make one per call.
- **What holds a Swift value** — `isSwiftValueHolder` and `toSwiftValue` from `packages/tswift/src/value.ts`.
- **`as unknown as X`** — only for Proxy returns where TypeScript can't see synthesized fields. The Proxy MUST actually deliver every field the target type claims.
- **Inline `import("...")` type imports** — never. Always emit top-level `import { ... }` or `import type { ... }`.
- **Catch variables** — `useUnknownInCatchVariables: true` is on. Write `catch (e) { const msg = e instanceof Error ? e.message : String(e); ... }`.
- **Discriminated unions** — `SwiftType` (`codegen/swift-type.ts`) is one. Narrow on `k`.
- **Don't cast through `as number`** — `BigInt(fn(...) as number)` truncates u64 returns above 2^53. Use `fn(...) as bigint` directly.

**Formatting is Bun's, with a line for each call of a chain** (`packages/fmt`), which the formatter has no option for: `bun fmt` runs that script. An editor that formats by itself, without `bun fmt`, puts short chains back on one line. The rules of both tools are in `bunfig.toml`.

## SwiftUI for all views and controls

Everything inside the window must be SwiftUI — Text, Button, TextField, VStack, etc. AppKit is ONLY used for the application, its event loop and what SwiftUI has nothing for, such as the menu bar icon in `examples/todo`. The exception is `examples/sketch`, which shows AppKit by itself. Elsewhere, do NOT use NSButton, NSTextField, or other AppKit controls as a workaround.

## No dylibs in git

All `.dylib` files are build artifacts, and so is everything in `generated/`. `bun install` makes both. By hand:

```bash
bun run build            # the native libraries
bun run codegen          # packages/tswift/generated/
make -C tests/fixtures   # Swift the tests call; needs the other two
```

## How To Work

### TDD — strict

1. Write failing test FIRST
2. Run test, confirm it fails
3. Write minimal implementation
4. Run test, confirm it passes
5. Commit

Never write implementation without a failing test.

### Verification at every step

- **What is generated:** compare it before and after a change to a generator; every difference needs a reason.
- **Symbol existence:** a symbol is there if the SDK's `.tbd` files or `dlsym` say so.
- **Value correctness:** compare bytes against reference fixtures compiled from Swift.
- **Round-trip calls:** call Swift function, check return value matches expected.
- **Swift source as ground truth.** Before guessing at any ABI fact, grep the local Swift source clone (`../swift-source/`) and cite the file + line in commits.

## Symbols

**No mangled name is written by hand**, in code or in tests. Names come from the SDK and its compiler, through the catalog:

| To get | Use |
|---|---|
| Something to call | an import from `tswift/SwiftUI` or `tswift/Foundation` (`generated/api/`), or `swift` in `swiftui/swift.ts` |
| A type's metadata | `swift.types.nominal("Swift.Array", [element])` |
| A type's or protocol's descriptor | `swift.types.descriptor("SwiftUI.View")` |
| A witness table | `swift.types.requireWitness(type, "Swift.Hashable")` |
| A function of a test's own library | a catalog of its interface (`tests/fixtures/Makefile`) |

Two exceptions: names the ABI fixes, in `runtime/` with the rule they come from (`QOMQ` after a function that gives `some P`; `swift_…` functions), and a test of what reads symbols, where the symbol is its input.

**Libraries are opened by name:** `rt.dl.openFramework("SwiftUI")`, which knows where Swift's own modules are; `rt.swiftCore` for the standard library. Only `DlsymHelper` and the constructor of `SwiftRuntime` have paths of system Swift libraries.

## Common Pitfalls

1. **Who owns a value.** `SwiftValue` destroys what it holds when it is collected. An initializer consumes its arguments; other functions borrow them ("Who owns an argument" in runtime.md).
2. **A buffer known only by its address is garbage.** `ptr(buf)` does not keep `buf`; `keepAlive(buf)` after the call does (testing.md).
3. **`bun --version` first** when something crashes that crosses threads: below 1.4.2 bun itself does.
4. **`[NSApp run]` blocks forever** — `launchScenes` handles events one turn at a time.
5. **Test against real SwiftUI symbols**, not just test fixtures. Some ABI patterns only appear in real frameworks.
6. **The SDK is PINNED**: `PINNED_SDK_VERSION` in `packages/tswift/src/codegen/sdk.ts`, exactly 27.2 (macOS 27 since 2026-09-19, the user's decision). `findSdk` looks for it in the Command Line Tools and every Xcode in /Applications; without it, codegen warns and uses what `xcrun` has, and some generated names differ. Never write an SDK path; call `getActiveSDKPath()`. How to move is said there.
7. **ObjC varargs** — `method_getTypeEncoding()` does not encode variadic params; use `objcVarArgs()` helper (arm64: up to 6 fixed args; x86_64: up to 4 fixed args, no float variadics — both caps enforced by the JS guard). The generated classes leave such methods out.
8. **ObjC NSException safety** — Calling a method that may raise (abstract-class init, doesNotRecognize) panics Bun unless wrapped via `objcMsgSafe(target, sel, args[])` (0..6 int/pointer args) or `objcMsgSafeInvocation(target, sel, [{type, value}, ...])` (any sig via NSInvocation, ~10x slower). The catch happens in `packages/tswift/src/trampoline/objc_safe.m` — the only ObjC-syntax source file in the project, and the ONLY place compiled non-Swift, non-pure-C code is allowed.
9. **ObjC block params** — a generated method takes a function where it wants a block, and makes the block from the signature in the SDK's headers (`method_getTypeEncoding()` writes `@?` and drops it). To make one yourself, use `createBlockForMethod()` from `packages/tswift/src/objc/block.ts`, which has the signature from `generated/objc/_blocks.ts`, made from the SDK's headers, and throws a structured error naming the missing precedence level when it cannot. `createTypedBlock()` takes an explicit signature.
10. **Objective-C calling TypeScript** — a delegate's method or a block runs on the JavaScript thread, whichever thread calls, and the caller waits (`objc/callback.ts`). Blocking that thread on work that calls back (`waitUntilFinished`, a concurrent enumeration) is therefore a deadlock.
11. **ObjC visibility is a header lookup, never a name test.** `sdkDeclarations()` in `packages/tswift/src/objc/declarations.ts` has every method the SDK declares for macOS, as Clang reads the headers. Do NOT reintroduce `selector.startsWith("_")` — the runtime's method list carries every installed category, 63% of which no public header declares, and plenty of those are lowercase. `bun run packages/tswift/scripts/objc-visibility-report.ts` prints the current split.

## Topic-scoped detail (auto-loaded by path)

The following rule files are auto-loaded by the harness when files matching their `paths:` frontmatter are touched. Read them directly when working in those areas:

- **What generates code** → @.claude/rules/codegen.md
- **Calling Swift, views, memory, async** → @.claude/rules/runtime.md
- **Swift's source, and where to look** → @.claude/rules/swift-abi.md
- **Tests** → @.claude/rules/testing.md

When in doubt, the source of truth for an ABI fact is the Swift source clone at `../swift-source/` (see swift-abi.md).
