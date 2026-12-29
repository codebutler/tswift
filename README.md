# tswift

Write native macOS apps in TypeScript with SwiftUI and AppKit. **tswift** calls Apple's Swift and Objective-C frameworks directly from [Bun](https://bun.sh) over FFI—no hand-written wrappers, no WebViews, and no Swift compiler required at runtime.

The TypeScript API is generated directly from the macOS SDK on your machine, exposing SwiftUI's actual views, modifiers, and types alongside Objective-C frameworks like AppKit.

> **Warning:** tswift is unstable and in early alpha. APIs, import paths, and generated bindings may change without notice.

## Quick Look

### SwiftUI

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

### AppKit (Objective-C)

You can also use Objective-C frameworks directly—subclassing Cocoa classes, overriding methods, and passing JS functions as delegates or blocks:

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
    for (const { x, y } of this.dots) {
      NSBezierPath.bezierPathWithOvalInRect([x - 8, y - 8, 16, 16]).fill();
    }
  }
}

const app = launchApp();
// Style mask 11n = titled | closable | resizable; backing 2n = buffered.
const window = NSWindow.alloc().initWithContentRect_styleMask_backing_defer(
  [200, 200, 480, 320],
  11n,
  2n,
  false,
);
window.isReleasedWhenClosed = false;
window.title = "Click me";
window.contentView = new Dots();
window.delegate = makeNSWindowDelegate({
  windowWillClose: () => NSApplication.sharedApplication.terminate(null),
});
window.makeKeyAndOrderFront(null);
await app.run();
```

## No Wrappers

Most native bridges require hand-maintained glue code for every API they expose. tswift avoids that entirely:

- **One small native runtime covers all Apple APIs.** Roughly 1,800 lines of Swift, C, Objective-C, and assembly (supporting both Apple Silicon and Intel) handle arbitrary Swift and Objective-C calls generically. Only SwiftUI needs a handful of generic adapter types (such as a `View` wrapper that delegates `body` to TypeScript).
- **Everything else is generated from your macOS SDK:** 25,385 Swift functions and 82,889 Objective-C methods, with full TypeScript types.
- **Adding new frameworks takes zero native code.** Enabling another Apple framework is a single entry in [`api-frameworks.ts`](packages/tswift/src/codegen/api-frameworks.ts)—`FoundationModels` was added without writing a line of native code. Wrapping [your own Swift library](#calling-your-own-swift-libraries) takes one CLI command.
- **No Swift compiler needed to build or run apps.** For Swift features that have no exported symbol in Apple's dylibs (default arguments, `@_alwaysEmitIntoClient` functions, key paths), tswift generates and precompiles per-module client libraries (~12 MB total) when tswift itself is built—not when you build your app. See [How It Works](#how-it-works) for details.

## Examples

| Example | Description |
|---|---|
| [`examples/todo`](examples/todo) | Compact SwiftUI to-do app with an AppKit menu bar status item. |
| [`examples/sketch`](examples/sketch) | Pure AppKit drawing pad with a custom `NSView`, toolbar, menus, undo, and printing. |
| [`examples/chat`](examples/chat) | Local LLM chat app backed by Apple Foundation Models or [Ollama](https://ollama.com). |
| [`examples/landmarks`](examples/landmarks) | View-for-view port of Apple's Landmarks sample app. |
| [`examples/kitchen-sink`](examples/kitchen-sink) | Showcase of 99 SwiftUI view types. |

## Requirements & Installation

tswift is not published to npm yet. To build and run it locally, you need:

- Apple Silicon Mac
- macOS 27
- Bun 1.5 or later
- Xcode 27.2 or Command Line Tools 27.2

```bash
git clone https://github.com/codebutler/tswift.git
cd tswift
bun install              # builds the native libraries and generates SDK bindings
bun run examples/todo/TodoApp.ts
```

The initial `bun install` takes a few minutes because it compiles the native libraries and runs SDK codegen. Subsequent codegen runs (`bun run codegen`) take under a minute.

### Using tswift in another project

Pack the workspace package and install the tarball in your project:

```bash
(cd packages/tswift && bun pm pack)
```

Then in your project:

```bash
bun add ./tswift-0.1.0-alpha.0.tgz
bun pm trust tswift
```

`bun pm trust tswift` is required so Bun runs the `postinstall` script that generates bindings against your local SDK. Without it, imports fail with `Cannot find module '…/generated/…'`.

> **TypeScript note:** If you type-check with `tsc`, disable `noUncheckedIndexedAccess` in `tsconfig.json`. `bun init` enables it by default, and tswift's generated/runtime sources do not currently compile with it enabled.

## Usage Guide

### Swift-to-TypeScript Conventions

| Concept | Swift | TypeScript (`tswift`) |
|---|---|---|
| Function calls | `VStack(spacing: 12) { … }`<br>`Text(verbatim: "Hi")` | Unlabeled args first, labeled args in an object, trailing closure last:<br>`VStack({ spacing: 12 }, () => […])`<br>`Text({ verbatim: "Hi" })` |
| Nil & primitives | `nil`, `Double`, `Int`, tuples, option sets | `null` for `nil`; `number` (`Double`) and `bigint` (`Int`)—either is accepted when unambiguous; arrays for Swift arrays, tuples, option sets, and view builders |
| Views & state | `struct Counter: View`<br>`@State`, `@Environment(Todos.self)`, `@Environment(\.colorScheme)`, `@Namespace` | `class Counter extends View` with `body()` (as a type, `View` represents any view)<br>`this.state(0)`, `this.model(Todos)`, `this.environmentValue("colorScheme")`, `this.namespace()` (`ViewModifier` uses `body(content)`) |
| Observable models | `@Observable class Todos`<br>`$model.name`, `$count` | `class Todos extends Observable` (views track properties read in `body()`; assign new arrays instead of mutating in place)<br>`bind(model, "name")`; pass `this.count` directly for state bindings |
| View builders | `if`, `if let`, `ForEach` | `when(cond, () => …)` / `when(opt, (v) => …)` (optional 3rd arg for `else`), `ForEach(...)` — imported from `"tswift/SwiftUI"` |
| Key paths | `\EnvironmentValues.colorScheme` | `keyPath(EnvironmentValues, "colorScheme")` |
| Subscripts | `scores["a", default: 0]`<br>`scores["a"] = 5` | `scores.subscript("a", { default: 0 })`<br>`scores.setSubscript("a", 5n)` |
| Swift extensions on JS values | `1234.5.formatted()`<br>`rect.insetBy(dx: 5, dy: 5)` | `asSwift(1234.5).formatted()`<br>`asSwift(rect, CGRect).insetBy({ dx: 5, dy: 5 })` |
| Associated-value enums | `switch result { case .success(let v): … }` | `caseOf(result)` returns a discriminated union (`{ name: "success", value: … }`) |
| Async & errors | `try await fetch()` | Returns a `Promise`; Swift errors throw a `SwiftError` whose `.error` holds the typed Swift error (e.g., `e.error instanceof URLError`) |

### Imports & Covered Frameworks

- **SwiftUI (views + helpers):** `tswift/SwiftUI` exports both Apple's SwiftUI API and the helpers used to write SwiftUI apps (`View`, `ViewModifier`, `Observable`, `ForEach`, `when`, `bind`, `launchScenes`, etc.).
- **General runtime helpers:** `tswift` exports cross-module utilities such as `asSwift`, `asObjC`, `keyPath`, `caseOf`, `launchApp`, and `SwiftError`.
- **Other Swift modules:** `tswift/Foundation`, `tswift/Charts`, etc.
  Generated bindings currently cover **25,385 functions** across SwiftUI, Foundation, the Swift standard library, Charts, Combine, CoreGraphics, CoreML, CryptoKit, FoundationModels, MapKit, PhotosUI, StoreKit, UniformTypeIdentifiers, and related support/overlay modules.
- **Objective-C frameworks:** `tswift/objc/AppKit`, `tswift/objc/Foundation`, etc., covering every macOS system framework that exports Objective-C classes.
- **Per-class Objective-C imports:** You can import individual classes such as `tswift/objc/AppKit/NSWindow` instead of the whole framework barrel. Under `bun`, this trims ~50 ms from startup time; under `tsc`, it avoids loading the entire framework (~400 MB less memory and ~1.5 s faster type-checking).

### Objective-C Interop & Subclassing

Objective-C APIs follow standard Cocoa conventions with colons mapped to underscores:

- **Instantiation:** `NSWindow.alloc().init()` or `new NSWindow()`
- **Properties:** `window.title = "Hi"`, `window.contentView?.subviews.count`
- **Blocks & completion handlers:** Pass ordinary JS functions; completion handlers passed into your callbacks are callable functions.
- **Delegates:** Use generated delegate factories, e.g.:
  ```ts
  makeCLLocationManagerDelegate({
    locationManager_didUpdateLocations: (manager, locations) => { … },
  });
  ```
- **Subclassing AppKit & Swift classes:** Extend Objective-C classes directly in TypeScript and override getters/methods:
  ```ts
  class Canvas extends NSView {
    strokes = 0;
    override get acceptsFirstResponder() { return true; }
    override mouseDown(event: NSEvent) {
      super.mouseDown(event);
      this.strokes += 1;
    }
  }
  const canvas = Canvas.alloc().initWithFrame([0, 0, 200, 100]);
  ```
  Swift `open` classes can also be subclassed (`class CustomEncoder extends JSONEncoder { … }`) and constructed with `new`. For Swift classes bridged to AppKit (like `NSHostingView`), use `asObjC(NSHostingView, NSView)` when subclassing or calling Objective-C methods.

### Calling Your Own Swift Libraries

Compile your Swift library with library evolution and module interface emission enabled (`-enable-library-evolution -emit-module-interface`), then generate TypeScript bindings with the `tswift` CLI:

```bash
bunx tswift Kit.swiftinterface libKit.dylib --out src/swift
```

This emits `src/swift/Kit.ts` (along with its library metadata and a client dylib if needed for inlinable/default-arg functions), which you can import like any SDK module.

### Packaging a Standalone `.app` Bundle

```bash
bun run package examples/todo/TodoApp.ts --name Todo --id com.example.todo
```

This builds a self-contained `dist/Todo.app` bundle, ad-hoc signed for the local Mac. Your TypeScript is ahead-of-time compiled using Bun's compiler (currently marked experimental by Bun; type errors fail the build). An empty packaged app is roughly **122 MB**, almost all of which is the embedded Bun runtime.

## Performance

### App-level: Apple's Landmarks sample (`examples/landmarks`)

| Metric | Native Swift | tswift | Ratio |
|---|---:|---:|---:|
| Launch time (to first window on screen) | 0.58 s | 0.82 s | 1.4× |
| CPU time during launch | 1.20 s | 1.38 s | 1.2× |
| Memory usage (3 s after launch) | 115 MB | 188 MB | 1.6× |
| App bundle size (excluding images) | 2 MB | 122 MB | — |

### Microbenchmarks (`benchmarks/calls.ts` vs. `benchmarks/calls.swift`)

| Benchmark | Native Swift | tswift | Ratio |
|---|---:|---:|---:|
| Construct and lay out a 100-row view | 8.3 ms | 16.9 ms | 2.0× |
| `Text("Hello").bold().padding(8)` | 0.17 µs | 18 µs | 110× |
| `"hello".uppercased()` | 0.01 µs | 3.1 µs | 310× |

Individual FFI calls cost a few microseconds because tswift performs at runtime what the Swift compiler resolves statically: roughly a third of per-call overhead is overload resolution, and most of the rest is marshaling arguments and return values into Swift's ABI layout. SwiftUI's actual layout and rendering run natively in both cases (accounting for about half the 100-row benchmark). In practice, overhead is mainly noticeable when constructing large numbers of views in a single frame (at 60 Hz, one frame budget is 16.7 ms).

*Measured on an M1 Pro running macOS 27 and Bun 1.5.0, comparing release Swift builds against AOT-compiled tswift bundles. Launch numbers are the median of five runs (including one cold launch); call benchmarks report the best of multiple batches on a normal desktop session.*

## How It Works

Swift has no C-style FFI header format: symbols are name-mangled, generic functions take hidden type-metadata and witness-table arguments in compiler-determined positions, and `swiftcc` uses custom register conventions. Guessing any part of the ABI crashes. Instead of hand-writing wrappers or parsing Swift syntax in TypeScript, tswift queries Apple's compilers once against your local SDK and generates typed bindings and a dispatch catalog.

### 1. SDK Codegen

`bun run codegen` runs in under a minute and produces ~28,800 generated files under `packages/tswift/generated/` (gitignored):

1. **Declarations:** Every Swift framework ships a `.swiftinterface`. tswift invokes `swift-frontend -dump-ast -dump-ast-format json` to obtain the compiler's type-checked AST—every type, function, parameter label, default value, and generic constraint.
2. **Symbols:** Exported symbol names are read from the SDK's `.tbd` files and joined with the AST by USR (Unified Symbol Resolution ID). No mangled names are constructed by hand.
3. **Hidden generic parameters:** To discover the exact order of implicit metadata and protocol witness table arguments for generic functions, tswift synthesizes minimal stub bodies for each interface declaration, compiles to LLVM IR, and reads the compiler-emitted parameter layout directly.
4. **C type names:** `swift-symbolgraph-extract` provides Swift's imported names for C and Objective-C types.

For example, this SwiftUI declaration:

```swift
nonisolated public func tracking(_ tracking: CGFloat) -> Text
```

produces a runtime catalog entry and TypeScript method signature:

```ts
// Catalog entry (abbreviated)
{
  symbol: "$s7SwiftUI4TextV8trackingyAC12CoreGraphics7CGFloatVF",
  context: "SwiftUI.Text",
  params: [{ label: "", type: "CoreGraphics.CGFloat" }],
  result: "SwiftUI.Text",
  …
}

// Generated declaration
tracking(arg: number): Text;
```

For Objective-C, a small `libclang` helper parses all public macOS SDK headers in a single pass—extracting **82,889 methods** along with nullability annotations and full block signatures—and cross-checks them against the Objective-C runtime for the current OS.

### 2. Client Libraries for No-Symbol APIs

Some Swift APIs do not exist as exported symbols in Apple's dylibs: `@_alwaysEmitIntoClient` functions, default argument generators, key path literals, and metadata for imported C types are normally compiled into each caller binary. When tswift itself is built, it generates and compiles per-module client dylibs exporting these thunks via the real Swift compiler. Packaged apps bundle these dylibs, so end users never need Xcode or Swift installed.

### 3. Runtime Dispatch & Bridging

When you run `Text("Hi").tracking(2)`:

1. The runtime looks up `tracking` in the catalog, resolves the overload using Swift's ranking rules, and fetches any required type metadata or witness tables from the Swift runtime.
2. A small assembly trampoline loads arguments into the exact registers expected by Swift's calling convention (including `self`), invokes the native symbol, and reads the return registers back into JavaScript.

Callbacks work in reverse: a TypeScript function passed to Swift becomes a Swift closure backed by a reference-counted context. When SwiftUI or AppKit invokes it—even from a background thread—the trampoline dispatches execution onto the JavaScript thread and blocks the native caller until it returns.

Core operations like string construction, value copy/destroy, protocol conformance checks, and `@Observable` dependency tracking are handled by the Swift runtime itself. TypeScript `View` and `Observable` subclasses are exposed to SwiftUI through a small set of prebuilt generic Swift adapters that store an ID and delegate back to TypeScript.

## Known Limitations

- **Intel Macs are untested.** Universal (`arm64` + `x86_64`) native binaries are built, but tswift has only been run on Apple Silicon.
- **Large `List` views are eager.** `List` materializes all rows upfront (1,000 rows take the better part of a second). Use `LazyVStack` inside a `ScrollView` for large collections.
- **Skipped Swift APIs.** Operators, macros, and a small set of non-callable declarations are omitted from the generated API; the full list with reasons is in `skippedFunctions` inside `generated/api/_functions.ts`.
- **Key path gaps.** Subscript key paths (`\.[0]`), optional chains (`\.a?.b`), and key paths on TypeScript-defined classes are not supported.
- **Task groups.** Adding a child task to a Swift task group while an earlier call from the same closure is still unawaited is not supported.
- **Objective-C type precision.** Element types of Objective-C arrays are not checked at compile time, and protocols whose methods are all optional (including most delegates) accept any object in TypeScript.
- **Subclassing limits.** Subclasses can override superclass methods, but not initializers or Swift methods returning `some P`. You cannot expose new custom selector methods to Objective-C (such as a button target action); override `sendAction_to` on the control instead (see `examples/sketch`).
- **Timer precision in apps.** Global `setTimeout`/`setInterval` and `Bun.sleep` wake the app event loop on time, but timers created via `node:timers` imports or `AbortSignal.timeout` may fire up to 50 ms late while the app is idle.
- **App termination.** AppKit does not automatically invoke `applicationShouldTerminateAfterLastWindowClosed`; terminate explicitly from your window delegate's `windowWillClose`.
- **Code signing & notarization.** Packaged `.app` bundles are ad-hoc signed for local use only. Notarization has not been tested.

## Contributing

Bug reports and pull requests are welcome. When reporting a failing API call, please include the equivalent Swift code, the TypeScript you wrote, and the full error output. Code changes should include a test that fails without the fix.

### Development Commands

```bash
bun run typecheck            # TypeScript check (must pass with 0 errors)
bun lint                     # Linter (no-explicit-any enforced)
bun fmt                      # Format code (one line per chained call)
make -C tests/fixtures       # Build Swift test fixtures
bun test tests/runtime       # Run test suites (also codegen, objc, abi, integration, smoke)
bun run codegen              # Regenerate SDK bindings
```

### Repository Layout

- `packages/tswift` — Core library, native trampolines/adapters, and SDK codegen.
- `packages/package-app` — Standalone `.app` bundle packager.
- `packages/fmt` — Formatter wrapper preserving chained-call layout.
- `examples/*` — Standalone example apps importing `tswift`.
- `tests/` — Unit, ABI, codegen, Objective-C, runtime, integration, and smoke test suites.

See [`CLAUDE.md`](CLAUDE.md) for engineering guidelines and [`.claude/rules/`](.claude/rules) for detailed documentation of the codegen pipeline, runtime architecture, Swift ABI notes, and testing conventions.

## License

[MIT](LICENSE), except [`examples/landmarks`](examples/landmarks), which is a port of Apple's sample code and remains under [Apple's license](examples/landmarks/LICENSE.txt).
