---
paths:
  - docs/swift-abi/**
  - packages/tswift/src/runtime/**
  - packages/tswift/src/trampoline/**
---

# Swift ABI reference

## Swift source reference

Before guessing at any ABI fact, grep the local Swift source clone first.

- **Path:** `../swift-source/` (a sibling of this repo). **Outside the repo**, not committed.
- **Version:** `swift-6.4.x-DEVELOPMENT-SNAPSHOT-2026-09-17-a`. The compilers here are Apple Swift 6.4.2 (Command Line Tools, which the generators use) and 6.4.4 (Xcode), and upstream has no release tag of 6.4, so the two are close and not the same. Where they disagree, the compiler is right.
- **Re-clone if missing:** `cd .. && git clone --depth 1 --branch swift-6.4.x-DEVELOPMENT-SNAPSHOT-2026-09-17-a https://github.com/swiftlang/swift.git swift-source`.
- **Cite file + line in commits.** When you encode an ABI fact in code, reference where it came from.

Key files: `include/swift/ABI/Metadata.h`, `MetadataValues.h`, `ValueWitness.def`, `MetadataKind.def`, `KeyPath.h`, `Task.h`, `ExistentialContainer.h`, `Runtime/Metadata.h`, `docs/ABI/Mangling.rst`, `docs/ABI/KeyPaths.md`, `docs/ABI/CallingConventionSummary.rst`, `lib/IRGen/GenCall.cpp`.

**Or ask the compiler.** `swiftc -emit-silgen` says who owns what, `-emit-ir` how something is passed, and `swift-demangle -tree-only` what a symbol is of. That is better than reasoning from the documents.

`docs/swift-abi/` has extracts of layouts, flags and conventions; its README lists them. If one disagrees with the source, the source wins.
