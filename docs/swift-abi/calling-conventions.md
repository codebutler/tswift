# Swift calling conventions on ARM64 / x86-64

Source: `../swift-source/docs/ABI/CallingConventionSummary.rst`,
`CallingConvention.rst`, and `lib/IRGen/GenCall.cpp` (the source of
truth for how the compiler lowers Swift → LLVM IR calls).

This repo runs exclusively on ARM64 macOS. x86-64 exists for future
compat but no production code paths go through it.

## ARM64 register roles

From `CallingConventionSummary.rst:128` table + Swift extensions on
callee-saved registers:

| Register    | Role (Swift)                                 | Preserved? |
|-------------|----------------------------------------------|------------|
| `x0`-`x7`   | Integer / pointer args 1-8, also return 1-8  | No (args)  |
| `x8`        | Indirect result location (structs returned by ref) | No  |
| `v0`-`v7`   | Floating-point / SIMD args 1-8, also return 1-8 | No       |
| `x16`,`x17` | Scratch (dyld may clobber, else free)        | No         |
| `x18`       | **RESERVED — do not touch**                  | —          |
| `x19`       | Callee-saved                                 | Yes        |
| `x20`       | **Swift `self` register** (context ptr)      | Yes        |
| `x21`       | **Swift error return register**              | Yes        |
| `x22`       | **Swift async context register**             | Yes        |
| `x23`-`x28` | Callee-saved                                 | Yes        |
| `x29`/`fp`  | Frame pointer                                | Yes        |
| `x30`/`lr`  | Link register                                | No (via blr)|
| `sp`        | Stack pointer (16-byte aligned)              | —          |
| `v8`-`v15`  | Callee-saved (lower 64 bits only)            | Yes (lower)|

### Swift's three special callee-saved registers

- **`x20` = self / context.** Swift methods receive `self` in `x20`, not
  `x0`. The callee is expected to preserve it.
- **`x21` = error return.** Throwing functions store an error pointer in
  `x21` on the unwinding path, `x0` being undefined. Callers check `x21`
  after every throwing call; non-null means thrown.
- **`x22` = async context.** Async functions use `x22` to thread the
  current `AsyncContext*` through continuation tail-calls.

## AAPCS64 parameter allocation (integer vs. float banks are independent)

The AArch64 ABI allocates integer args to `x0-x7` and FP args to
`v0-v7` from two **independent** counters. The order of declaration in
the source signature is irrelevant for register assignment — only the
per-bank counter matters.

## Swift-specific passing rules

### Struct return shapes

From `lib/IRGen/GenCall.cpp` (the `expandIntoLoweredType` family):

| Struct size     | Convention                                                |
|-----------------|-----------------------------------------------------------|
| ≤ 16 bytes integer words  | Up to 4 words packed into `x0`-`x3`           |
| ≤ 16 bytes, all doubles   | HFA packed into `d0`-`d3`                      |
| > 4 words (32 bytes)      | **x8 indirect** — caller passes out-buf in x8 |

### Generic args are passed indirectly

When calling `func f<T>(value: T)` from a non-specialized caller, `T`'s
size is unknown at the callsite, so the ABI passes `value` as a
**pointer** (in `x0`) plus metadata for `T` (in `x1`). The callee uses
`T`'s VWT to copy/move as needed.

Contrast with a specialized call where `T == Int`: the compiler
generates a specialized entry and passes `value` in `x0` directly.

### Thick function pointers

A Swift closure is a 2-word value:

```
[+0x00]  function pointer (to the invoke function)
[+0x08]  context pointer  (captures HeapObject, or null for thin)
```

Passed as two separate register slots. The invoke-function signature
expects its context in `x20`.

### Witness method calls

A protocol witness call passes the witness table (WT) alongside `self`
and args. The concrete convention:

```
x0..xN = args
xN+1   = Self type metadata
xN+2   = witness table ptr
x20    = self (if instance)
```

### Error return (throwing functions)

```
Args:        x0-x7 (normal)
Return OK:   x0 has result,  x21 = 0
Return err:  x0 undefined,   x21 = SwiftError* (Error existential box)
```

Between calls, `x21` is callee-saved — a non-throwing call in the
middle won't clobber it. The runtime convention is that `x21 = 0` at
entry to every throwing function body and the caller checks it at exit.

### Async functions

Async functions do NOT have a normal return. They receive an
`AsyncContext*` in `x22` and, instead of returning, **tail-call** a
continuation function pointer stored at `context->ResumeParent`. See
[async-abi.md](async-abi.md) for the full picture.

## x86-64 register roles (reference only)

From `CallingConventionSummary.rst:14`.

| Register | Role                                             |
|----------|--------------------------------------------------|
| `rdi, rsi, rdx, rcx, r8, r9` | Integer args 1-6                  |
| `xmm0`-`xmm7` | FP args 1-8                                 |
| `rax, rdx, rcx, r8` | Integer return 1-4                    |
| `rax` | Also varargs xmm count                              |
| `r12` | Swift error return                                  |
| `r13` | Swift `self`                                        |
| `r14` | Swift async context                                 |
| `r15` | Callee-saved (GOT-ptr on non-Apple)                 |

## Sanity spot check

- `x20` = Swift `self` — confirmed: `CallingConventionSummary.rst:152`
  labels x20 as "``self``" in the Swift column.
- `x21` = Swift error return — confirmed: `CallingConventionSummary.rst:155`.
- `x22` = Swift async context — confirmed: `CallingConventionSummary.rst:157`.
- `x8` = indirect result location — confirmed: `CallingConventionSummary.rst:140`.
