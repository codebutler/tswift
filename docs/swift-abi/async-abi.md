# Swift async ABI

Source: `../swift-source/include/swift/ABI/Task.h`, `Executor.h`,
`TaskStatus.h`. Swift 6.3.

`packages/tswift/src/runtime/swift-async.ts` and `packages/tswift/src/trampoline/swift_async.c`
are what this project does with it.

Empirical evidence for the resume convention (otool -tV
libtest-async.dylib):
  - `asyncDouble` TY1_:  `ldr d0, [x22, #0x20]` → `fmul d0, d0, d1` →
    `br x0` → resume reads `d0` from context, multiplies, **passes
    result in d0** before tail-branching.
  - `asyncPair`   TY2_:  loads result words to `x0, x1`, `br x2` →
    **(Int, Int) returns in x0/x1**.
  - `asyncQuad`   TY2_:  loads result words to `x0, x1, x2, x3`,
    `br x4` → **(Int, Int, Int, Int) returns in x0..x3**.

Empirically, the resume convention for a Swift 6.3 `async throws`
function passes the SwiftError pointer in **x20 / r13** (Swift's
SwiftSelf / `swift_context` register), NOT in x21 / r12 (the
SwiftError register used for normal throwing-sync calls). For a
non-throwing async resume site, x20 / r13 is undefined.

## The async calling convention — 60-second summary

Async functions do not "return". Instead they:

1. Receive an `AsyncContext*` in `x22` (the async-context register).
2. When they would normally return, they **tail-call** a continuation
   function whose address is stored at `context->ResumeParent`.
3. That continuation function is itself a suspension point: it reads
   its own context (the parent's), and eventually tail-calls ITS
   parent's ResumeParent, and so on until the top-level task completes.

Because each suspend/resume boundary is compiled as a separate
top-level function, the entire async "call stack" lives in the heap
as a linked list of `AsyncContext`s.

## AsyncContext — the minimum context

Source: `Task.h:815`.

```cpp
class alignas(MaximumAlignment) AsyncContext {
  AsyncContext                 *Parent;       // [+0x00]
  TaskContinuationFunction     *ResumeParent; // [+0x08] — ptrauth-signed
};
```

So the minimum AsyncContext is 2 words (16 bytes), aligned to 16 bytes.

```
[+0x00]  Parent         (AsyncContext* — the calling context, for tail-call chain)
[+0x08]  ResumeParent   (function ptr — what to tail-call when this context is done)
[+0x10]  (subclass-specific data…)
```

### TaskContinuationFunction signature

A resume function has the async calling convention (`SWIFT_CC(swiftasync)`):

```cpp
SWIFT_CC(swiftasync)
void resume(SWIFT_ASYNC_CONTEXT AsyncContext *context);
```

- The context arg arrives in `x22` (not `x0`).
- Callee tail-calls its own `ResumeParent` when done.
- Normal Swift args are passed via register / spilled in the caller-
  allocated frame inside the context, not through x0-x7.

## Subclasses of AsyncContext

### YieldingAsyncContext (`Task.h:850`)

Adds a `YieldToParent` function pointer for async-generator-style yields
(used internally by `AsyncSequence`, iteration, etc.):

```
[+0x00..0x0F]  AsyncContext base
[+0x10]  YieldToParent    (TaskContinuationFunction*)
```

### ContinuationAsyncContext (`Task.h:865`)

Used by `withUnsafeContinuation` / `withCheckedContinuation` bridges.
This is the shape a C bridge would use to resume Swift from a callback:

```
[+0x00..0x0F]  AsyncContext base
[+0x10]  Flags                 (FlagsType — CanThrow, IsExecutorSwitchForced)
[+0x18]  AwaitSynchronization  (atomic — races continuation-ready vs. await)
[+0x20]  ErrorResult           (SwiftError* — set by throwing resume)
[+0x28]  NormalResult          (OpaqueValue* — result buffer for successful resume)
[+0x30]  ResumeToExecutor      (SerialExecutorRef — which executor to hop to)
```

### FutureAsyncContext (`Task.h:936`)

Bare `AsyncContext` shape, but represents `Task { ... }` / detached tasks
whose result is a future of T.

### AsyncContextPrefix / FutureAsyncContextPrefix (`Task.h:958`, `:970`)

Layouts that appear IMMEDIATELY BEFORE the AsyncContext in memory,
used by adapter shims to bridge Swift's async-call convention with the
ResumeTask interface (called from the job-running loop):

```
AsyncContextPrefix:
[-0x18]  asyncEntryPoint   (SWIFT_CC(swiftasync) entry fn)
[-0x10]  closureContext    (HeapObject* for captured state)
[-0x08]  errorResult       (SwiftError*)

FutureAsyncContextPrefix:
[-0x20]  indirectResult    (OpaqueValue* — where to write Task's T)
[-0x18]  asyncEntryPoint
[-0x10]  closureContext
[-0x08]  errorResult
```

## AsyncFunctionPointer — what `$s<name>Tu` symbols point at

Source: `Executor.h:405`.

```cpp
template <class AsyncSignature>
class AsyncFunctionPointer {
  CompactFunctionPointer<AsyncFunctionType> Function;  // [+0x00]
  uint32_t ExpectedContextSize;                         // [+0x04]
};
```

So an async function's entry symbol is NOT a code address — it's an
**8-byte struct**:

```
[+0x00]  Function            (int32 rel ptr to the actual code)
[+0x04]  ExpectedContextSize (uint32 — how many bytes of AsyncContext the callee needs)
```

To call an async function, the caller:
1. Dereferences the AsyncFunctionPointer to get the real entry address.
2. Reads `ExpectedContextSize` to know how much context to allocate.
3. Allocates that context in the task's stack (via `swift_task_alloc`).
4. Populates Parent / ResumeParent / args in the new context.
5. Tail-calls the entry with `x22 = &context`.

## Task lifecycle

```
swift_task_create(taskCreateFlags, options, resultType,
                  closureEntry, closureContext)
    → AsyncTaskAndContext { AsyncTask *, AsyncContext * }
```

Creates a heap-allocated task that, when enqueued, will invoke
`closureEntry` with the given context. The task is a subclass of `Job`
(see `Task.h:293`) which is itself a `HeapObject` — so standard retain
/ release applies.

### Enqueuing a task

```
swift_task_enqueue(Job *job, SerialExecutorRef executor)
swift_task_enqueueGlobal(Job *job)   // enqueue on global (dispatch) pool
swift_task_enqueueTaskOnExecutor(AsyncTask *task, SerialExecutorRef executor)
```

Tasks can be enqueued on a specific `SerialExecutor` (e.g. an actor) or
on the global GCD-backed pool.

### Context switching / awaiting

```
swift_task_switch(SWIFT_ASYNC_CONTEXT AsyncContext *resumeToContext,
                  TaskContinuationFunction *resumeFunction,
                  SerialExecutorRef newExecutor);
```

Synchronously suspend the current context and schedule resumption on
`newExecutor`. Used by `@MainActor` hops and similar.

## Continuations — the FFI bridge primitive

```
swift_continuation_init(ContinuationAsyncContext *context,
                        AsyncContinuationFlags flags)
    → AsyncTask*

swift_continuation_await(ContinuationAsyncContext *context)  // SWIFT_CC(swiftasync)
swift_continuation_resume(AsyncTask *continuation)
swift_continuation_throwingResume(AsyncTask *continuation)
swift_continuation_throwingResumeWithError(AsyncTask *continuation,
                                           SwiftError *error)
```

This is the intended API for FFI bridging: Swift code creates a
continuation, hands it to C, then awaits. C code eventually calls
`swift_continuation_resume` from any thread to wake Swift. The error
variant resumes with a thrown error.

## Sanity spot check

- `AsyncContext` minimum layout = 2 ptrs (Parent, ResumeParent) —
  confirmed: `Task.h:815-847`.
- `x22` is the async-context register — confirmed in
  `CallingConventionSummary.rst:157` ("Async context" in Swift column
  for x22 row).
- `AsyncFunctionPointer` = {rel ptr, u32 ctx size} — confirmed:
  `Executor.h:405-414`.
