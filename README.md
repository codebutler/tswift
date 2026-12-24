# tswift

SwiftUI apps in TypeScript. [Bun](https://bun.sh) calls Apple's Swift and
Objective-C libraries directly: the views are SwiftUI's own, under Swift's own
names, with types.

```ts
import {
  Button,
  Color,
  Font,
  launchScenes,
  Text,
  View,
  VStack,
  WindowGroup,
} from "tswift/SwiftUI";

class Counter extends View {
  private readonly count = this.state(0);

  body() {
    return VStack({ spacing: 12 }, () => [
      Text(`Count: ${this.count.value}`)
        .font(Font.largeTitle)
        .foregroundStyle(Color.blue),
      Button("Increment", () => {
        this.count.value += 1;
      }),
    ]).padding(24);
  }
}

const app = launchScenes(() => WindowGroup({ id: "main" }, () => new Counter()));
app.openWindow("main");
await app.run();
```

Objective-C's frameworks are there too, AppKit among them. Their classes can be
extended, and a delegate or a block is made of functions:

```ts
import { launchApp } from "tswift";
import {
  makeNSWindowDelegate,
  NSApplication,
  NSBezierPath,
  NSColor,
  type NSEvent,
  NSView,
  NSWindow,
} from "tswift/objc/AppKit";

class Dots extends NSView {
  private dots: { x: number; y: number }[] = [];

  override mouseDown(event: NSEvent) {
    this.dots.push(this.convertPoint_fromView(event.locationInWindow, null));
    this.needsDisplay = true;
  }

  override drawRect() {
    NSColor.systemPinkColor.setFill();
    for (const { x, y } of this.dots)
      NSBezierPath.bezierPathWithOvalInRect([x - 8, y - 8, 16, 16])
        .fill();
  }
}

const app = launchApp();
// Titled, closable and resizable; buffered.
const window = NSWindow.alloc()
  .initWithContentRect_styleMask_backing_defer([200, 200, 480, 320], 11n, 2n, false);
window.isReleasedWhenClosed = false;
window.title = "Click me";
window.contentView = new Dots();
window.delegate = makeNSWindowDelegate({
  windowWillClose: () => NSApplication.sharedApplication.terminate(null),
});
window.makeKeyAndOrderFront(null);
await app.run();
```

## No wrappers

A bridge usually has native code for each thing it exposes, and somebody has to write
more of it whenever Apple adds something. Here nobody does.

- **One small piece of native code serves all of Apple's API.** It is about 1,800 lines of
  Swift, C, Objective-C and assembly, for both kinds of Mac. One routine makes the calls,
  whatever a function takes and returns. Only SwiftUI has something of its own there: a
  few generic types for it to call, such as a `View` that asks TypeScript for its body.
- **The rest is generated from the SDK on your Mac:** 25,385 functions of Swift's and
  82,889 methods of Objective-C's, with their types.
- **Another library takes no native code of yours.** One of Apple's is a name in
  [a list](packages/tswift/src/codegen/api-frameworks.ts). FoundationModels, the language
  model on your Mac, came without a line of it. For
  [a Swift library of your own](#your-own-swift), it is one command.
- **An app needs no Swift compiler** where it runs, nor to be built.

Some Swift is generated as well, and compiled by Apple's compiler. What Swift compiles into
its callers, such as default arguments and key paths, is in no library of Apple's, so tswift
has one for each module, 12 MB together. They are built with tswift, not with your app.
[How it works](#how-it-works) has the details.

## Where it stands

**This is an alpha.** Names and import paths can still change. It is an independent
project, not one of Apple's or Bun's.

- [`examples/todo`](examples/todo) is a small app, with a menu bar icon.
- [`examples/sketch`](examples/sketch) is a drawing pad in AppKit alone: a view that draws itself, a toolbar, menus, undo, printing.
- [`examples/chat`](examples/chat) is a chat with a language model on your Mac: Apple's, or one in [Ollama](https://ollama.com).
- [`examples/landmarks`](examples/landmarks) is Apple's Landmarks sample, ported view for view.
- [`examples/kitchen-sink`](examples/kitchen-sink) shows 99 kinds of view.

## Install

Not on npm yet. You need a Mac with Apple silicon, macOS 27, Bun 1.5 or later, and
Xcode 27.2 or its Command Line Tools.

```bash
git clone https://github.com/codebutler/tswift.git
cd tswift
bun install              # builds the native libraries, then generates the API
bun run examples/todo/TodoApp.ts
```

The first install takes a few minutes, as it compiles the native libraries and generates
the API. Generating again takes about one.

To use it from another project, make a package with `bun pm pack` and add that.
Bun does not run a package's install script until you trust it, and this one
generates the API:

```bash
bun add ./tswift-0.1.0-alpha.0.tgz
bun pm trust tswift
```

Without it, imports fail with `Cannot find module '…/generated/…'`. If you run
`tsc`, turn off `noUncheckedIndexedAccess`, which `bun init` turns on and
tswift's own sources do not pass.

## Writing Swift in TypeScript

- **Calls.** Arguments without a label come first, in order; those with one go in
  an object; a trailing closure is last.
  `Text("Hi").padding(8)`, `VStack({ spacing: 12 }, () => […])`, `Text({ verbatim: "Hi" })`.
- **Values.** `null` is `nil`. A number is a `Double` and a bigint an `Int`, and
  either is accepted where only one fits. An array is an array, an option set, or
  what a builder contains. A tuple is an array.
- **Views.** `class … extends View`, with a `body()`. As a type, `View` is any view. `this.state(0)` is `@State`,
  `this.model(Todos)` is `@Environment(Todos.self)`, `this.environmentValue("colorScheme")`
  is `@Environment(\.colorScheme)`, `this.namespace()` is `@Namespace`.
  `ViewModifier` is the same with `body(content)`.
- **Models.** `class … extends Observable` is `@Observable`. Views follow what
  their bodies read. `bind(model, "name")` is `$model.name`; pass `this.count` itself
  for `$count`. Assign a new array rather than changing one in place.
- **In builders,** `when(condition, () => …)` is `if`, and `when(value, (v) => …)` is
  `if let`, for a value that may be missing. A third argument is `else`. They are in
  `tswift/SwiftUI`, as all that a view is written with.
- **Key paths.** `keyPath(EnvironmentValues, "colorScheme")` is `\EnvironmentValues.colorScheme`.
- **Subscripts.** `scores.subscript("a", { default: 0 })` reads and
  `scores.setSubscript("a", 5n)` assigns.
- **Swift's members of a JavaScript value.** `asSwift(1234.5).formatted()`, `asSwift(rect, CGRect).insetBy({ dx: 5, dy: 5 })`.
- **Enums.** `caseOf(result)` is Swift's `switch`: `{ name: "success", value: … }`, and
  TypeScript knows what each case carries.
- **Async functions** give promises, and errors Swift throws are thrown. What Swift threw
  is the `error` of what you catch: `e.error instanceof URLError`.
- **Imports.** A module of Swift's is `tswift/SwiftUI`, `tswift/Foundation`; a
  framework of Objective-C's is `tswift/objc/AppKit`. One class of it is
  `tswift/objc/AppKit/NSWindow`, which starts about 50 ms sooner than all of AppKit
  under plain `bun`, and saves `tsc` 400 MB of memory and a second and a half. What goes with any of them,
  such as `asSwift`, `keyPath` and `launchApp`, is in `tswift`.
- **Objective-C** objects are made as in Objective-C, `NSWindow.alloc().init()`, or with `new`. A name has `_` for each `:` inside it. Properties are
  properties: `window.title = "Hi"`, `window.contentView?.subviews.count`.
  A block is a function. A delegate is made of functions: `makeCLLocationManagerDelegate({
  locationManager_didUpdateLocations: (manager, locations) => … })`. A completion handler that one is given is a function to call.
- **Your own AppKit views and windows** extend Apple's classes:

  ```ts
  class Canvas extends NSView {
    strokes = 0;
    override get acceptsFirstResponder() { return true; }
    override mouseDown(event: NSEvent) { super.mouseDown(event); this.strokes += 1; }
  }
  const canvas = Canvas.alloc().initWithFrame([0, 0, 200, 100]);
  ```

  So can Swift's own `open` classes be, `class Mine extends JSONEncoder { … }`, which are
  made with `new`. One that AppKit knows too is extended as `asObjC(NSHostingView, NSView)`.

The API covers SwiftUI, Foundation, the standard library, Charts, Combine, CoreGraphics,
CoreML, CryptoKit, FoundationModels, MapKit, PhotosUI, StoreKit, UniformTypeIdentifiers
and a few smaller modules: 25,385 functions. Objective-C covers every system framework that has classes.

### Your own Swift

Build the library with `-enable-library-evolution -emit-module-interface`, and

```bash
bunx tswift Kit.swiftinterface libKit.dylib --out src/swift
```

writes `src/swift/Kit.ts`, to import like the rest.

### Making an app

```bash
bun run package examples/todo/TodoApp.ts --name Todo --id com.example.todo
```

makes `dist/Todo.app`, with everything in it, signed for this Mac only.
Your TypeScript is compiled ahead of time, with Bun's compiler, which its makers call
experimental; a type error stops it. An app is about 122 MB before it has any content,
nearly all of it Bun.

## Performance

Apple's Landmarks sample, as Apple wrote it and as `examples/landmarks`:

| | Swift | tswift | |
|---|---|---|---|
| Launch, until its window is on screen | 0.58 s | 0.82 s | 1.4× |
| CPU time used by then | 1.20 s | 1.38 s | 1.2× |
| Memory, 3 seconds later | 115 MB | 188 MB | 1.6× |
| Size, without the photographs | 2 MB | 122 MB | |

Single calls (`benchmarks/calls.ts` and `calls.swift`):

| | Swift | tswift | |
|---|---|---|---|
| Make and lay out a view of 100 rows | 8.3 ms | 16.9 ms | 2.0× |
| `Text("Hello").bold().padding(8)` | 0.17 µs | 18 µs | 110× |
| `"hello".uppercased()` | 0.01 µs | 3.1 µs | 310× |

A call from TypeScript costs microseconds because it does at run time what Swift's compiler
does beforehand: a little under a third of it is choosing the overload, and most of the rest
is putting arguments and results where Swift wants them. SwiftUI's layout and drawing are the
same code in both, and about half of the time for the 100 rows. An app feels the
difference where it makes many views at once: a frame at 60 Hz is 16.7 ms.

Measured on an M1 Pro with macOS 27 and Bun 1.5.0, both apps built for release and
tswift's compiled ahead of time. Launches are the median of five, one of them the first;
calls are the best of many batches. Some other programs were running.

## What does not work

- **It has never run on an Intel Mac.** The code for it is built, and that is all.
- **A long `List` is slow.** It makes all of its rows before it shows any: 1,000 take most of
  a second. A `LazyVStack` in a `ScrollView` makes those on screen.
- What is left out of the API is listed with the reason, in `skippedFunctions` in
  `generated/api/_functions.ts`: mostly operators and macros.
- Key paths of subscripts and optional chains.
- Adding a task to a task group while something else the closure called has not been awaited.
- Objective-C arguments have the header's type, but an array is not checked for what it holds,
  and a protocol whose methods are all optional, as most delegates' are, accepts any object.
- A class can override its superclass's methods, but not its initializers, nor a Swift method
  that returns `some P`. It cannot add methods for Objective-C to call, as a button's target
  would need; override the button's `sendAction_to` instead, as `examples/sketch` does.
- In an app, a timer from an import of `node:timers`, or `AbortSignal.timeout`, can be 50 ms
  late. The global `setTimeout` and its like, and `Bun.sleep`, are on time.
- AppKit does not ask `applicationShouldTerminateAfterLastWindowClosed`. Quit in the window's
  `windowWillClose`.
- An app is signed for the Mac it was made on. Notarizing one has not been tried.

## How it works

Swift has no stable way to call it from another language: no headers, names that are
encoded, arguments that nobody writes. A guess at any of it crashes. So nothing here is
guessed, and nothing here reads Swift. Apple's own compilers are asked, once, on your Mac,
and what they answer is written down as TypeScript.

### Asking the compilers

`bun run codegen` takes under a minute. For Swift, module by module:

1. **What is declared.** Every framework comes with a `.swiftinterface`, the text of its
   public API. Swift's compiler reads it and dumps what it understood as JSON
   (`swift-frontend -dump-ast -dump-ast-format json`): every type, function, parameter,
   default and constraint, checked and resolved.
2. **What it is called in the library.** The SDK lists each library's symbols in `.tbd`
   files. Both sides have the compiler's own id of a declaration, and are joined by it. No
   name is put together by hand.
3. **What it is passed.** A generic function also takes the types it is used with and how
   each conforms to its protocols, in an order that only the compiler knows. An interface
   has no code, so each function is given a body that never returns, the module is compiled,
   and the compiler's intermediate code (LLVM IR) names every argument.
4. **What Swift calls C's types** comes from `swift-symbolgraph-extract`.

`Text.tracking` starts as this line of Apple's:

```swift
nonisolated public func tracking(_ tracking: CGFloat) -> Text
```

and ends as an entry of the catalog, which says how to call it (shortened here), and a
declaration, which says so to TypeScript:

```ts
{ symbol: "$s7SwiftUI4TextV8trackingyAC12CoreGraphics7CGFloatVF", context: "SwiftUI.Text",
  params: [{ label: "", type: "CoreGraphics.CGFloat" }], result: "SwiftUI.Text", … }

tracking(arg: number): Text;
```

For Objective-C, Clang reads every public header of the SDK in one go, through `libclang`,
and gives 82,889 methods with their types, what can be `nil`, and the signature of each
block. The Objective-C runtime says which of them this macOS has.

All of it is in `packages/tswift/generated`, 28,797 files, and none of it is in git.

### What has no symbol

Some of Swift's API is in no library. Default arguments, functions marked
`@_alwaysEmitIntoClient` and key paths are compiled into each program that uses them. For
those the real compiler makes a library too, with one function for each, when tswift itself
is built. An app takes it along, and so needs no compiler.

### A call

`Text("Hi").tracking(2)` looks `tracking` up in the catalog, picks the overload by Swift's
own rules, and asks the Swift runtime for the types it needs. Then one function in assembly
fills the registers as Swift's calling convention has them, `self` included, calls Apple's
code, and brings back what is in the registers after it.

It goes the other way as well. A TypeScript function that is given to Swift becomes a
closure of Swift's, with a context that Swift counts references to. When SwiftUI calls it,
from whichever thread, it runs on the JavaScript thread while the caller waits.

What Swift does itself, it does: making strings, copying and destroying values, checking
conformances, and noticing what a view's `body` read. Views and models written in TypeScript
are shown to SwiftUI by a few generic types in Swift, which hold a number and ask TypeScript
for the rest.

## Contributing

Bug reports and pull requests are welcome. For a call that fails, say what it is in Swift,
what you wrote, and the whole error. A change needs a test that fails without it.

```bash
bun run typecheck
bun lint
bun fmt                      # one line for each call of a chain
make -C tests/fixtures       # Swift that the tests call
bun test tests/runtime       # and tests/codegen, objc, abi, integration, smoke
bun run codegen              # generate the API again
```

The library is in `packages/tswift`. The examples, the tests and what makes an app are
packages of their own, which import it by its name.

[`CLAUDE.md`](./CLAUDE.md) has the project's rules, and [`.claude/rules/`](.claude/rules)
how each part works, for people as much as for coding agents.

## License

[MIT](LICENSE), but for `examples/landmarks`, which is a port of Apple's sample and
under [Apple's license](examples/landmarks/LICENSE.txt).
