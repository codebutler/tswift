---
paths:
  - tests/**
  - tests/finalizer-drain-scan.ts
---

# Tests

```bash
bun test tests/codegen tests/abi tests/objc tests/harness   # what generates code, and the native code
bun test tests/runtime                                      # calling Swift
bun test tests/integration                                  # Apple's libraries, views, apps
bun test tests/smoke                                        # starts the examples
```

All from the top folder, whose `bunfig.toml` has what is loaded before them.

Each takes at most half a minute, and they can run at the same time. `make -C tests/fixtures` first: those are Swift libraries the tests call, with catalogs made from their interfaces.

`bun run codegen:check` generates everything twice and compares.

**Whether the declarations are true** is two tests of everything there is, and what a change to a generator or to the runtime breaks they find first:

- `tests/integration/declared-members.test.ts`: every symbol, every type a function mentions, and every member that a type is said to have. A generic type has a member if it has it with some of about 150 types, chosen so that each protocol has one that conforms.
- `tests/integration/declared-values.test.ts`: reads every property that takes no argument, and every one of the values that gives, and compares what comes back with the declared type. It runs in a process of its own, as some of Apple's stop it; those are listed. Async ones are not read: they ask the App Store.

A test that names a library to leave out hides what is wrong there. StoreKit was left out of the first version, and all its async properties crashed.

`benchmarks/` has what the README's performance table comes from: `calls.ts` and `calls.swift` time the same calls in both languages, `launch.swift` starts apps in turn. A busy machine makes launch times useless (15 seconds where 0.9 is right), so look at `uptime` first.

## Tests that need a display

`NSScreen.mainScreen` is null without one, and an app does not start: `objc-safe-full-result.test.ts`, `window-frame.test.ts` and `tests/smoke` fail there. A view in an `NSHostingView` does not need one: its body runs and it can be measured and drawn.

- **Some controls cannot be operated by a test.** SwiftUI's `Toggle` checkbox ignores `performClick:`, `accessibilityPerformPress` and synthesized events in a window off screen. What it draws can be checked, by pixels: what AppKit views SwiftUI uses depends on the SDK the running program was linked with (`vtool -show-build $(which bun)`).
- **MapKit's `Marker`** takes its size from the screen, and traps without one. `MapCircle` does not.

- **What a view draws of itself is not all of it.** The rows of a sidebar are missing from such a picture, and so is what scrolls behind a bar with a text field on glass; in Swift too. Draw the part by itself (`chat.test.ts`), or ask the `NSTableView` for its rows. On a locked screen the window server gives no picture of a window at all.
- **`ForegroundStyle().secondary` on an `Image` inside another `foregroundStyle`** never ends, and the stack overflows, in Swift too. `HierarchicalShapeStyle.secondary` is what Swift's `.secondary` means there.

## SwiftUI can run a body once more than it has to

SwiftUI skips a body when the view equals the last one, but it works out how to compare a type on another thread, and compares raw bytes until it has. A test that counts bodies then sees one too many on a busy machine: `swift-view.test.ts` in 5 of 60 runs. `tests/helpers/preload.ts` (from `bunfig.toml`) sets `AG_ASYNC_LAYOUTS=0`, which makes it wait. A Swift app does the same: in 96 of 96 launches of a small one, a view equal to the last ran again and its `==` was never called; with the variable, in none. It costs one extra run of a body, so apps leave it alone.

## A buffer known only by its address is garbage

`ptr(buf)` does not keep `buf` alive. In a loop that uses only the saved address,
the optimizing compiler drops the last reference, the collector frees the buffer,
and native code goes on writing to it. The crash then shows up somewhere
unrelated: `tests/abi` died in bun's own parser while loading the NEXT file, in
6 of 6 runs, with every file passing alone. Read the buffer after the call, inside the loop.

A crash that needs a second file, goes away with `BUN_JSC_useDFGJIT=0`, or moves
between bun versions is this until shown otherwise, not a bun bug.

## Landmarks

`tests/integration/landmarks.test.ts` opens every screen of `examples/landmarks`
without the photographs and fails if any body or closure throws. It does not
compare pixels with Apple's app; that needs Apple's zip and an unlocked display.

## A crash that moves

One test file crashes, and passes alone: something before it freed or overwrote memory. `bun run tests/finalizer-drain-scan.ts` runs each file by itself and then collects garbage, which finds a file that destroys a value twice. If that finds nothing:

- `bun --version`: below 1.4.2, bun crashes or hangs when another thread calls back, with no Swift involved.
- `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` rules out bun's transpiler cache, which crashed at start in 1.3.14.
- Log what `rt.dealloc` frees that `rt.alloc` never gave, and where each `SwiftValue` over such an address was made.
- A list of files does not keep the order `bun test <directory>` has. To bisect, `--preload` a plugin whose `onLoad` gives files outside a list no contents.
- If it moves when you add logging, look for a buffer whose size came from the wrong type.
- If it is the Swift compiler that crashes, now and then, run it with `MallocScribble=1`, which fills memory as it is freed: one that crashed once in CI, and in none of 1,200 runs here, then did every time. `Bun.spawn` does not pass on a variable set after bun started.

Do not fix one by running files in separate processes.
