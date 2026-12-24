# Swift ABI extracts

Short extracts of what Swift's source says about layouts and conventions. They were made from 6.3; what the project uses was checked against 6.4. The source wins: `.claude/rules/swift-abi.md` says where it is.

| File | Covers |
|---|---|
| [metadata-layouts.md](metadata-layouts.md) | metadata of structs, enums, classes, tuples, functions; descriptors; value witness tables |
| [metadata-flags.md](metadata-flags.md) | kinds and flag bits |
| [calling-conventions.md](calling-conventions.md) | registers on arm64 and x86_64 |
| [async-abi.md](async-abi.md) | async contexts, function pointers, tasks, continuations |
| [existential-container.md](existential-container.md) | `any P`, by value and for classes |
| [runtime-functions.md](runtime-functions.md) | the runtime's `swift_*` functions |

In the source, `../swift-source/`:

| Question | File |
|---|---|
| Layout of metadata | `include/swift/ABI/Metadata.h` |
| Flags, kinds | `include/swift/ABI/MetadataValues.h`, `MetadataKind.def` |
| Value witnesses | `include/swift/ABI/ValueWitness.def` |
| Mangling | `docs/ABI/Mangling.rst` |
| Key paths | `docs/ABI/KeyPaths.md`, `include/swift/ABI/KeyPath.h` |
| Layout of enums | `docs/ABI/TypeLayout.rst`, `lib/IRGen/GenEnum.cpp` |
| Registers | `docs/ABI/CallingConventionSummary.rst` |
| How a call is lowered | `lib/IRGen/GenCall.cpp`, `GenProto.cpp` |
| Who owns an argument | `lib/SIL/IR/SILFunctionType.cpp` |
| Tasks | `include/swift/ABI/Task.h`, `Executor.h` |
| Runtime functions | `include/swift/Runtime/` |
