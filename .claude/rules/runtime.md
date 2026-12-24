---
paths:
  - packages/tswift/src/*.ts
  - packages/tswift/src/runtime/**
  - packages/tswift/src/swiftui/**
  - packages/tswift/src/trampoline/**
  - examples/**
---

# Calling Swift

## The path of a call

`runtime/function-call.ts` (`FunctionLibrary`) finds the function a name and its arguments mean, works out its generic parameters, and puts everything where Swift wants it. The catalog has what it needs to know (codegen.md). Below it:

| File | Does |
|---|---|
| `swift-call.ts`, `trampoline/swift_call_*.s` | one call: a struct with every register and the stack (`swift_call.h`) goes in, and comes back with the results |
| `aggregate-abi.ts` | which registers a value travels in, from its layout |
| `swift-types.ts` | metadata of a type the catalog names; what a value's type says about generic parameters |
| `metadata-map.ts` | what is known of a type, or a list of them, by metadata |
| `vwt.ts` | copy, move and destroy a value of any type |
| `closure.ts`, `trampoline/closure_entry.c` | a Swift closure of any type that runs TypeScript and waits for its result |
| `method-entry.ts`, `trampoline/method_entry.c` | code for a place in a class's table, for a method TypeScript overrides; it goes on in `closure_entry.c` |
| `lent-value.ts` | what a coroutine lends: which registers, and what is in memory |
| `action-callback.ts`, `trampoline/action_callback.c` | the same for `(…) -> Void`, which need not wait |
| `cross-thread.ts`, `trampoline/cross_thread.c` | takes a call from another thread to the JavaScript thread, through CoreFoundation's run loop or bun's, whichever turns first |
| `callback-context.ts`, `trampoline/bs_callback_context.swift` | a closure's context: a real Swift object |
| `swift-string.ts`, `swift-array.ts`, `trampoline/bs_standard_library.swift` | Swift makes and reads its own `String` and `Array` |
| `index.ts` (`SwiftRuntime`) | memory, metadata accessors, conformances |

**There is one function to call Swift with**, `bs_swift_call`, for every signature. Do not add others: a call that does not fit is a bug in what fills the struct.

- **More than four registers goes by address**, and so does what `codegen/passing.ts` calls address-only, whatever its size.
- **A C struct can have more in it than Swift lists**: bit-fields and unions. `Decimal` is one. It is a Swift value and not a plain object then, and what is not listed travels as whole numbers (`hiddenBytes` in `field-reflection.ts`). A bit-field in the room before an aligned member looks like that room and is not noticed; no struct in the catalog has one.
- **A plain object says nothing of its type**, so `{ rawValue }` fits `K.Value` only where an argument before it says what `K` is: `attributes.setSubscript(LinkAttribute, …)`.
- **In a generic function a value of a parameter's type goes by address**, as the function does not know its size.
- **Results** come in x0-x3 and d0-d3, or are written where x8 says. A thrown error is in x21.

## What is worked out once

A call costs microseconds, and an app makes thousands for a screen, so nothing that stays true is asked again. `tests/runtime/repeated-call.test.ts` counts what a second call asks Swift about types, and the symbols it looks up: none.

- **By metadata:** value witnesses (`VWT.of`), generic types, conformances, opaque results, layouts. Swift never frees metadata.
- **By function:** `factsOf`, what a declaration says, and `receiver`, what the type a member is called on adds to that. `FunctionLibrary.add` forgets both, as a new library can bring a conformance.
- **Why an overload does not fit is a function** (`Why`), called only when the error is thrown. Most overloads are rejected in calls that succeed.
- **The choice itself is not remembered.** It depends on values and not only on types: whether a number is whole and fits, whether a string is one character, what a closure returns. A key that leaves one out picks another overload than Swift would, and says nothing.

## Who owns an argument

An initializer or a setter takes ownership, any other function borrows, unless the declaration says otherwise: `__owned`, `consuming` and `sending` give the argument away, `__shared` and `borrowing` do not, and a `consuming` or `__consuming` method takes the value it is called on. The catalog records it as `consumed` on a parameter and `consuming` on a function, and `function-call.ts` passes a copy. Wrong in one direction is a double free and in the other a leak; `swift-api-tuples.test.ts` crashes without it.

A result is written through x8 only when it is the function's one result. Several, or one beside a result in registers, are ordinary arguments (lib/IRGen/GenCall.cpp:711, 1116).

A closure is lent its arguments too, and TypeScript gets copies. One declared `(consuming T) -> …` is given them (`consumes` in the catalog): they are moved, which also works for a type that cannot be copied, such as `Continuation`. A closure that is only lent one of those is refused.

## Errors

A function that `throws` leaves a reference in x21. One that says what, `throws(E)`, leaves 1 there, and the error itself is where the result would be, or where one more argument says (`Thrown` in `function-call.ts`; `expandParameters`, lib/IRGen/GenCall.cpp:2108). That argument comes last, but before the type and conformance that a protocol's requirement is given.

- **It is in registers only if the result is too**, or there is none, and if it is made of whole numbers and pointers.
- **A generic `E` that no argument shows is `any Error`**, as TypeScript can throw anything.
- **A closure that throws something that is not an `E`** has its error printed, and Swift gets zeros, as from one that cannot throw.
- **A closure without arguments is run before the call when its type decides something.** If it throws then, Swift gets the error when it calls it, unless what it returns was needed; then the call throws the closure's error.
- A Swift value that is an `Error` can be thrown as it is: `throw KitchenError.empty`.
- **What is caught is a `SwiftError`**, which holds the `any Error` and lets go of it when collected. Its `error` is the Swift value, opened when it is first read.

## Enums

`caseOf(value)` takes a copy apart as Swift's own reflection does (`EnumImpl`, stdlib/public/runtime/ReflectionMirror.cpp:634): the tag, then what the case carries. The tag is the index of the case's field record. TypeScript knows the cases from `[cases]`, which only the type checker sees.

- **An `indirect` case carries a box**, and its field record says so. The value is in the box, for making one too.
- **A type that cannot be copied is refused**, as there is no copy to take apart.
- **What a case carries is `unknown`** where its type has no TypeScript, such as a closure Swift would have to reabstract.

`instanceof` works for every Swift type: a class has its subclasses' objects, a protocol whatever conforms to it, and a generic type without arguments the values of all.

## The arguments nobody writes

After its own arguments a generic function takes the metadata of its type parameters and then a witness table for each conformance, but not those Swift can read from an argument: the metadata of `self`, or an object of a generic class such as a `KeyPath` (`PolymorphicConvention`, lib/IRGen/GenProto.cpp). **Never work out which.** The catalog has them for each function, in order (`hidden`), from the compiler; see "What a function is passed" in codegen.md. `passSelf` in `function-call.ts` passes exactly those.

An opaque result is different: `swift_getOpaqueTypeMetadata` wants every parameter and table, whatever the function was passed (`genericArguments`).

## Closures

An initializer CONSUMES an `@escaping` closure (`@owned`), a method borrows it (`@guaranteed`), and a non-escaping closure is always borrowed (`swiftc -emit-silgen`).

- **The context owns the callback.** Its `deinit` reports back (`callback-release.ts`), and only then is the TypeScript function let go. Never give Swift a function pointer with a zero context: nothing would tie the callback to the copies Swift keeps.
- **A `(…) -> Void` closure called on another thread is queued**, and runs after Swift's call has returned. An argument that is an address, or a reference it was only lent, is gone by then. `isSupportedClosureArgType` (`closure-arg-types.ts`) is therefore scalars only; everything else goes through `closure.ts`, where the caller waits.
- **A call that waits when the program ends** gets a zeroed result.
- **bun keeps about 16 KB of a `JSCallback` even after `close()`**, so there is one for all closures of a kind, which finds the function by an id in the context.
- **A closure of Swift's that a closure is given is a function**, `ImageRenderer.render((size, draw) => …)`. One that does not escape can be called only until the closure returns, and throws after. CoreFoundation's objects have to be given their type: `draw(asSwift({ _ptr: context }, CGContextRef))`, which Swift cannot check either.
- **A closure or a method with several results**, some of them written to memory, is given their addresses as arguments, by the same rule as a call (`answer` in `function-call.ts`). x8 is not set then.
- **Finalizers run between turns of the event loop.** A test that counts what is alive after `Bun.gc(true)` must `await` first.

## Methods that TypeScript overrides

A method is answered as a closure is, with `self` where a closure has its context. Two things are different:

- **An accessor for changing a property in place is a coroutine** (`_modify`, and `_read` for `@_borrowed`). It returns twice: first with what it lends and the code to go on with, then when the caller is done. Its frame is gone in between, so `self` is read before it returns. More than four registers of lent value put the last ones in memory, with their address in the fourth (lib/IRGen/GenCall.cpp:820).
- **The code is never freed**, as Swift never frees a class. There is one for each override of each class.

## Views and models written in TypeScript

`packages/tswift/src/swiftui/view.ts`: `View` and `ViewModifier` (with `state()`, `model()`, `environmentValue()`, `namespace()`), `Observable`, `State`, `bind`. SwiftUI sees the generic Swift types in `packages/tswift/src/trampoline/swiftui_adapters.swift` (`BSView`, `BSStore`), which hold an id and ask TypeScript for the body. They are a separate dylib so that programs without views do not load SwiftUI.

- **Observation uses Swift's own registrar.** Reads during `body` are replayed on SwiftUI's thread through `BSFrame`, so a body re-runs only for the properties it read. A change counts when a property is ASSIGNED; mutating an array in place does not.
- **Equal is unchanged, as in Swift.** Assigning an equal value to a model or `State` notifies nobody, and SwiftUI skips a view whose fields all equal the last one's. A view with `#private` fields cannot be compared, so it always re-runs. `bind()` bindings never compare equal, on purpose: comparing them removed a re-run that Apple's app has.
- **Passing state on is not reading it.** A `State` handed to a child as a binding leaves the parent alone (Swift's `$state`); `bind(model, key)` does make the parent depend on the property (Swift's `$model.key`). `runtime/held-binding.ts`.
- **`environmentValue(key)` is a dependency because it is declared**, like Swift's `@Environment(\.key)`, whether or not the body reads it.
- **`viewPins` is scoped during `body`** (`runtime/view-pins.ts`): what a body builds is released once SwiftUI has copied the result. Outside a body, pins last for the life of the runtime. A constructor that takes a child's bytes without copying them therefore double-frees; copy with `VWT.initializeWithCopy`.
- **Releases are reported through `onNativeRelease`** (`runtime/callback-release.ts`) and run on the next drain on the JS thread.

## The event loop

`launchScenes` (`scene-app.ts`) enters `-[NSApplication run]` once, because only that starts AppKit's update cycle, and then waits for events INSIDE AppKit, one per turn (`runEvents` in `application.ts`). Polling and leaving gave a segmented control the wrong width in 5 of 24 launches; waiting gave 0 of 78.

**AppKit and bun each have an event loop, and one thread between them.** bun has no function to run its own from within AppKit's, so they take turns, and the app sleeps in AppKit until one of these (`runtime/bun-loop.ts`):

- **An event.**
- **bun has something to do.** bun waits for all but timers in one kernel queue, which is a file descriptor that dispatch can watch. It is found by what it does, as a worker has one of its own: it can be read after bun is woken, and not after its turn. If a new bun has none that does, the app looks every 4 ms, as it did until December 2026, and `event-loop.test.ts` fails.
- **A timer is due.** Those are not in the queue, so `noteTimers` puts a function in front of `setTimeout`, `setInterval`, `setImmediate` and `Bun.sleep`. bun runs one in any turn that begins when it is due, so it is forgotten then; keeping it a millisecond longer made 17 turns of each tick. Not noted, and up to 50 ms late (`LONGEST_SLEEP`): one started before the app, an import from `node:timers`, `promisify(setTimeout)`, `timer.refresh()`, and bun's own, such as `AbortSignal.timeout`.
- **Native code has called JavaScript** (`runtime/entry.ts`), which can have left a promise. Every `JSCallback` that Swift or Objective-C can call says `entered()` first; a new one has to as well.

A turn of bun's is two `Bun.sleep(0)`: one is over before bun has looked in its queue. The timer that wakes the app is dispatch's strict one, as macOS puts others off by 9 of 20 ms. The test runs with no limit to the sleep, so what fails to wake the app never comes. An idle todo app takes 1.0% of a core, where it took 3.8%. All of that is the limit: with 250 ms it is 0.4%, and without one 0.0%.

`launchApp` (`application.ts`) is the same without a scene, for windows of AppKit's own. As neither stays in `run`, AppKit never asks `applicationShouldTerminateAfterLastWindowClosed`; a window's `windowWillClose` can quit.

`openWindow` goes through `BSScene` in `swiftui_adapters.swift`, which calls SwiftUI's action from a scene's `onChange`: a window has to open during a SwiftUI update, as a Swift app's does, or its first keyboard focus is somewhere else. It is therefore not open yet when `openWindow` returns.

**A `Window` scene never opens this way**, in a Swift program with `addSceneRepresentation` either (macOS 27). Use a `WindowGroup`.

**SwiftUI's behavior depends on the SDK a program was linked against**, not the system's. `@tswift/package-app` stamps the bundle's executable with the current SDK for that reason, and an app run with plain `bun` behaves as bun's own SDK says.

## Async

`runtime/swift-async.ts` and `trampoline/swift_async.c` do it for any signature: `callSwiftAsync` runs an async function as a Swift task and gives a Promise, and `createAsyncClosure` makes a Swift async closure of a TypeScript function. Errors cross both ways. Everything `generated/api/` calls goes this way.

- Arguments have to stay in place until the Promise settles; the main queue is pumped meanwhile (`runtime/main-queue.ts`), by turns that never wait: JavaScript stands still during one.
- **Arguments on the stack:** an async function takes them off itself before it goes to the next, so `_bs_async_enter` (`swift_call_*.s`) puts exactly as many bytes there as the callee expects, and never cleans up.
- **Not supported:** an async CLOSURE with more arguments than there are registers; reading one throws. It would have to copy them into its context before it waits.
- **An async closure written in TypeScript runs in its Swift task, one call at a time** (`ClosureTask`). The task is suspended while TypeScript runs. A call that TypeScript makes resumes it on the JavaScript thread (`trampoline/bs_task_executor.swift`), is made there, and suspends it again, so `TaskGroup.addTask` and `Task.isCancelled` find the task they are in. `AsyncLocalStorage` says which closure is running, also after an `await`.
- **While an async function called in a closure has not returned, its task is busy.** Another async function gets a task of its own, and a synchronous one is called outside of any. `addTask` would crash there, having no parent (`swift_task_create_commonImpl`, stdlib/public/Concurrency/Task.cpp:838), so a function that changes an `inout` argument of the closure throws instead. One called on a copy (`const copy = group.value`) is not noticed, and crashes. The same goes for what an async function that has not returned is changing, as Swift's exclusivity has it.
- **Objective-C is called outside of the task**, as running a piece of one drains an autorelease pool. Outside of an async closure there is no task either.

## Facts to know

- **A packaged app has no JIT**: `@tswift/package-app` uses `bun build --compile --aot`, which is experimental and says nothing of `bun:ffi`. All of Landmarks works with it (2026-12-23, Bun 1.5.0). `eval` and `new Function` are interpreted, macros and `Bun.plugin` do not work, and only constant `import()` paths are found.
- **Pointers are `bigint`** (`FFIType.u64`). Objective-C's tagged pointers are above 2^53, so never `FFIType.ptr`, and never through `Number` but to pass to bun as a `Pointer`.
- **Sizes come from the type** (`VWT`: `size`, `stride`, `alignment`), never from a constant.
- **A type of C's has a descriptor in every library that uses it, and one metadata.** Compare the metadata (`isA`); the catalog has no descriptor for one. Never put such metadata together by hand: Swift's own comes from a library that uses the type, or from the client library.
- **`dlsym` finds symbols; `nm` does not**, in system libraries, which are in the shared cache and not on disk.
- **`any P`** is three words for the value or a box, its type, and a table for each protocol. Whether it is boxed depends on more than its size: something that cannot be moved bytewise always is (`IsNonInline`, MetadataValues.h:171). `any Error` is one reference.
- **A generic type's accessor cannot be called** as others are; `boundMetadata` (`generic-metadata.ts`) uses its descriptor. One that takes any number of types, or a number, is refused there: Swift would stop the program.
- **A static member of a generic type needs its type said**, `specialized(SIMD4, Swift.Float).zero`, and throws without, unless the member itself fixes it.
- **The x86_64 code has never run.** It is built and checked as text (`tests/abi`), because the development machine and CI are arm64 without Rosetta.
