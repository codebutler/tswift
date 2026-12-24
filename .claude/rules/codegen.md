---
paths:
  - packages/tswift/src/codegen/**
  - packages/tswift/src/objc/**
  - packages/tswift/generated/**
  - packages/tswift/scripts/**
---

# What generates code

`generated/`, `scripts/` and `src/` are in `packages/tswift/` here, unless the path says otherwise.

## Swift (`generated/api/`)

`packages/tswift/scripts/gen-function-catalog.ts` asks the compiler what each interface declares (`swift-frontend -dump-ast -dump-ast-format json`, `codegen/compiler-tree.ts`), takes the symbols from the SDK's `.tbd` files, and joins the two by USR, so it never reads Swift itself nor mangles a function's name. 25,385 functions of 21 modules (`codegen/api-frameworks.ts`). `runtime/function-call.ts` makes the call. Everything in `examples/landmarks` uses it.

- **`codegen/declarations.ts`** is every declaration in the tree under the names symbols use. A type a declaration mentions is a mangled name in the tree; it is demangled, never printed and read back. Two things to know: `_Concurrency` is `Swift` in symbols, which the compiler has hard-coded (lib/AST/Module.cpp:1956), and an extension can be of a typealias.
- **Whether a getter is `async`, or throws, its symbol does not say**, only its accessor's type in the tree (`effects` in `function-catalog.ts`): `Task.value`, `AppTransaction.shared`. Calling an async one as if it were not crashes.
- **A case that is unavailable on macOS is not listed**, as a function is not. Swift stops the program when it meets one. One that is newer than the system throws "needs macOS 27.2" (`caseVersions` in the catalog).
- **An extension does not repeat that its type is unavailable**, so ask `Declarations.availability(scope, …)`, which looks at the type and at those around it. macOS 27 no longer has `SystemLanguageModel.Adapter`, and the extension with its errors says nothing of that.
- **What a function is passed** beyond its arguments is the compiler's answer. An interface has no bodies, so `codegen/interface-bodies.ts` gives each function one that never returns and has the compiler emit the module: 79,000 symbols in 15 seconds. IRGen names each hidden argument after the type or conformance it is for (`%T`, `%T.Hashable`), and `codegen/hidden-arguments.ts` finds which of the function's own parameters and requirements each is. A name that fits none or several is a reason not to list the function. A protocol's requirement (`…Tj`) is the exception: its arguments have no names, and it always takes everything, `Self` last.
- **A method that a subclass can override is called through its dispatch symbol** (`…Tj`), which finds the one the object has, as Swift calls one of another library's (`shouldUseDispatchThunk`, lib/IRGen/IRGenSIL.cpp:8703). It is often the only symbol there is: `JSONEncoder.encode` has no other. An override has none of its own, and is left out if what it overrides can be called, which leads to it (`withoutInherited` in `catalog.ts`); if not, it is in `skippedFunctions`. A static member is looked for in the superclasses too (`inheritedStatics`), and called with the class it was asked of.
- **What Apple ships as source is called through the client library, never through a symbol of the same name**, which is an older function that can differ.
- **`codegen/passing.ts`** says whether a value goes by address, from the declarations. `any Error` is one reference and goes in a register, unlike other protocols' values.
- **`codegen/imported-names.ts`** asks `swift-symbolgraph-extract` for C and Objective-C types, for the protocols of a property's `some P`, and for the associated types `any P<A, B>` gives, both of which the tree leaves out. `NSObject` is a class and a protocol, so ask which.
- **Do not match Swift with a regular expression.** `tests/codegen/generator-imports.test.ts` lists every file of the generators that has one, and what it matches.
- **`some P` that a property gives** is found by a symbol named after the property, not after its getter. `SymbolCatalog` joins the two by what they demangle to (`descriptor` in the catalog).
- **What is generated has to pass `bun compile`,** which checks types as TypeScript 7 does and refuses the program for one error, an unused type parameter included. `bunx tsc` lets that one through; `tests/codegen/swift-declarations.test.ts` does not.
- **A generator that finds two answers throws**, and so does one that finds none where there must be one.

**What a type is of** (`codegen/type-parameters.ts`, `swift-declarations.ts`). `Array<number>` has its element in TypeScript too, and `DragGesture().onChanged((v) => …)` a `DragGesture.Value`:

- **A parameter is kept where a closure can be given a value that depends on it**, which is worked out over the whole catalog: 262 of 864 generic types keep some. `VStack` does not say what is in it, or every view's type would be a page long. So what a function returns can still be less exact than in Swift, and 102 functions give a closure such a type.
- **A parameter that nothing in TypeScript shows can be said**: `transformEnvironment(path, (v: Inout<number>) => …)`, as a `KeyPath` does not say what it leads to, and `withCheckedThrowingContinuation<number>(…)`.
- **17 of the 1,464 functions that give a closure something give it as `unknown` or a protocol**: initializers and static functions of a generic type or a protocol, whose parameters have no names there (11), `Self` in an actor and in Key-Value Observing (2), and `NotificationCenter` (4). Counted before `FoundationModels` was added, like the 102 above. Checking a file takes 4 to 17% longer than when all of them did.
- **A protocol's associated types are its parameters**, `Gesture<Value>`, if a closure is given one: 16 are. What each is in a type that conforms is in the interface, as a nested type or an alias (`associatedTypes` in `declarations.ts`). `Of<T, "SwiftUI.Gesture.Value">` is one of a type that is not known yet; it is read from `[holds]`.
- **Every type is an interface that extends its protocols'.** As an intersection of them, TypeScript compared every member of `Array<A>` with every one of `Array<B>` and ran out of stack. An interface cannot extend two that declare a member differently, so such a member is written again with all they say (`combined`).
- **The static members a protocol gives a type are of that type**: `Int.max` is a number (`…$Conformer<Self>`). What a protocol gives only to types that conform to another one is left to that one, if it declares it: an option set is `RawRepresentable`, which has a `hashValue` for what is `Hashable`, and is not.
- **What is known only by a protocol can be a plain value**: `AnimatablePair.first` is `VectorArithmetic | number`, as the `Double` it may hold comes back as one (`conformed`), and `some Collection` can be a string.
- **What a protocol gives only to some that conform is listed for all of them**: `hashValue` for an array of what is not `Hashable`, `SIMDMask.zero`. Reading one throws with what it needs, as Swift's compiler would. A static one of a type that is generic and has no arguments throws too, if a protocol it conforms to has it (`conforming` in the catalog).
- **`Widened<T>` is what comes back for a `T`**: TypeScript takes the `T` of `stride({ from: 0, to: 5 })` to be `0 | 5`, and an `Int` comes back as a number where it fits, whether or not a bigint was passed.
- **Functions with the same arguments are one**, with what is true of all their results: Swift chooses by what else is known of the types, and TypeScript would take the first. Those that give altogether different types stay as they are, the one Swift prefers first (44).
- **An interface's parameters are `out`**, which TypeScript checks. Finding out by itself took it 100 times the work, in each file that gives a closure an array.
- **Another library's declarations use Apple's as they are**: an associated type that only it needs is in its own interfaces (`writtenWith`).
- `tests/codegen/associated-types.test.ts` compares what the interfaces say with the runtime: 549 agree, also for generic types with arguments put in; 8 are tuples, whose labels are not kept; 125 cannot be asked. `tests/types/` is checked by `tsc` alone.

- **Writing a call:** unlabelled arguments in order, one plain object for the labels, a trailing closure last. `null` is nil; a JS number is `Double`, a bigint is `Int`; an array is an option set, an array or a builder's contents. A 64-bit integer comes back as `number | bigint`.
- **`$name`** is the function where a property has the same name, or could have: `Sequence.$count({ where })`, as every `Collection` has the number `count`.
- **`tswift/SwiftUI` is Apple's module and our helpers for it** (`src/swiftui/index.ts`), and `tswift` what goes with any module (`src/index.ts`); no name is in both. Four values of Apple's give way to ours: `View` and `ViewModifier`, which are classes to extend, and as types and for `instanceof` Apple's, any view; `State`; and `ForEach`, which hands to Apple's what is not a JavaScript array. The type `Binding<T>` is ours too, and the value `Binding` Apple's. `tests/integration/swiftui-module.test.ts` says so. Generated files import the module they need. **`swiftui/when.ts`** is `if` in a builder, for a boolean, and `if let` for anything else (a `boolean | undefined` is refused, as it could be either); **`swiftui/for-each.ts`** is `ForEach`, whose rows may be several views; **`swiftui/localized.ts`** interpolates into localized strings; **`swiftui/swift.ts`** has `asSwift` and `asObjC` (Swift's members of a JavaScript value or an Objective-C object, and the reverse), `equal` and `specialized(Type, …)`, which static members of a generic type need; **`swiftui/preference-key.ts`** makes a `PreferenceKey`.
- **A subscript is two functions**, as TypeScript has none with labels or types: `dict.subscript("a", { default: 0 })`, and `dict.setSubscript("a", 5)`, which takes what it assigns last. Swift passes that first (`passed` in the catalog). A protocol's requirement or a class's property can have a coroutine in place of a getter (`@_borrowed`, `Collection`'s for one), and is read through the client library. Only `InlineArray`'s four are left out, for the number among its parameters.
- **Tuples** are arrays in both directions, an `any P` that comes back is what it holds, and an `async` function gives a Promise.
- **Attribute macros** (`@Observable`, `@Entry`) have no symbol; `Observable` and `environmentValue` stand in. Nothing stands in for `@Generable`, so a language model gives text or `GeneratedContent`, never a type of TypeScript's.

**Nothing in an interface is left out silently.** What cannot be called is in `skippedFunctions` with the reason. Operators and global variables are among them, and so is a function with one label twice (`MutableSpan.swapAt(unchecked:unchecked:)`), since an object cannot hold it. Functions that are `internal` or `package`, unavailable on macOS, or obsoleted by Swift 5 are not API and are not listed.

**`nonisolated(nonsending)`**: such an `async` function is given its caller's actor before its arguments (`ImplicitActor`, two words; TypeScript gives none), and so is a closure of that type. A symbol's name says so for a closure and not for the function (`nonsending` in the catalog).

### The client library (`trampoline/client/`)

Swift compiles some of an interface into its callers, so Apple's libraries do not have it: functions marked `@_alwaysEmitIntoClient` or `@export(implementation)`, and every default argument that is not a literal. `packages/tswift/scripts/build-client-library.ts` has the real compiler do it once, for the package:

- `codegen/client-library.ts` writes the Swift: for each declaration, and each property's setter, a function `bs<n>` in an extension of the same type that calls it by name, or returns the default. Several ways to write one are tried in order (`ways`), because what compiles depends on more than the interface says.
- It writes from the compiler's trees, never from the interface's text. Types are printed from their demangled names (`codegen/swift-source.ts`). What an extension and a function each require is in the function's USR, which is its mangled name; the tree has an extension's `where` only as unresolved source. The names of generic parameters are in no resolved tree, so `genericNames` (`compiler-tree.ts`) has the parser print them. The one thing copied is what a default is.
- **A symbol does not say everything about ownership.** `__shared sending T` and plain `sending T` look the same in one, as do `borrowing T` and `T`. The words come from the parameter's flags in the tree.
- `codegen/client-library-build.ts` (`settle`) compiles all of them, moves each line the compiler refuses to its next way, raises a line's `@available` where the compiler says it needs a newer system, and records what is refused with the compiler's reason.
- **Each type of C's that an interface mentions has a function that returns its metadata**, `X.self` (`types` in the index, `emitted` in the catalog): 109. Most are in no library, since Swift makes the metadata of an imported type in whichever module uses it. The runtime asks for it only where no library describes the type.
- `<Module>.json` says which symbol stands for which declaration, by USR, what each default is, and what hidden arguments each function takes. Those come from an interface of the library itself, read as Apple's are. `codegen/client-functions.ts` finds it again when the catalog is generated. An SDK that writes a default differently has no entry for it, and leaving that argument out throws.
- These are ordinary Swift functions, so the catalog and `function-call.ts` treat them as any other. `CatalogFunction.client` names the library, which is opened when first needed.
- A default can decide what a generic parameter is (SE-0347); then its function returns `some P`, and stands outside any type, since the type's other parameters may not be known yet.

21 files, 13 MB together, for macOS 14 and later and both architectures; a little over a minute to build. **Refused: 231 of 6,293 functions and defaults** (counted before `UniformTypeIdentifiers` was added), nearly all in the standard library: results that cannot escape (`Span` and its kind) and code that uses `Builtin`. In SwiftUI: one of `LimitedAvailabilityTableColumnContent`, which the interface mentions and the module lacks. 174 of the standard library's, key paths included, differ on Intel (`Float16` and its kind) and are not found there.

### Key paths

`keyPath(EnvironmentValues, "colorScheme")` in `swiftui/swift.ts` is Swift's `\EnvironmentValues.colorScheme`, and `keyPath(Type, "self")` its `\Type.self`. The compiler makes each one: the client library has a function per public property, which returns the literal (`paths` in `client-library.ts` and in the catalog, parsed only when the first is asked for).

- The function is declared to give a `PartialKeyPath`, because which kind it is depends on the property. The object's class says so, and `FunctionLibrary.keyPath` goes by that.
- **5,759 of 5,891 properties have one.** Swift has none for the rest: `Span` and other results that cannot escape, getters that change the value, results that cannot be copied. Swift 6.4.4 crashes on a key path of a type with a parameter pack, so those are not tried.
- `appending({ path })` puts two together.
- **Not available:** key paths of subscripts (`\.[0]`), optional chains (`\.a?.b`), and properties of classes written in TypeScript, which have no Swift declaration to name. Nor can the generated `ForEach({ id: keyPath(…) })` tell what its rows are; `swiftui/for-each.ts` takes a function for `id`. `List` takes a key path.

**C's enums and option sets are `{ rawValue: 1n }`**, in both directions: `StrokeStyle({ lineCap: { rawValue: 1n } })`. Their cases have no names in TypeScript, as the interfaces have none: `CGLineCap.round` has to be looked up in C's header. `asSwift({ rawValue: 1n }, CGImageAlphaInfo).debugDescription` says what one is called.

**What Swift adds to a C struct is behind `asSwift`**, as its values are plain objects: `asSwift(rect, CGRect).insetBy({ dx: 5, dy: 5 })` (`CGRect$Members` in the declarations). What would change the value is not there, `formUnion` for one, as it would change a copy; and what only a protocol gives the type, such as `CGVector.scale`, is there at run time and not in the types.

**A generic enum's case needs its type said**, `specialized(Result, Swift.Int, Swift.Never).success(5n)`, as nothing given to `success` says the other one.

**Not callable.** Each has its reason in `skippedFunctions` (`generated/api/_functions.ts`); calling one throws. Most are operators; then macros; 48 that have no exported symbol and are not source either, nearly all of them inside the standard library; 73 of `NSHostingView` and its like that override Objective-C's, which `asObjC(view, NSView)` has; what the client library refuses; types no library exports a descriptor of; 106 of `Darwin.POSIXErrorCode`; types with a parameter pack or a number as a parameter; metatypes of a protocol. `type(of:)`, which the compiler has to compile itself. `withCheckedContinuation` and its three like cannot be called either, as nothing given to them says what they return; `withContinuation({ of: … }, …)` does. A JS array is not accepted for a generic collection; use `swift.array(type, […])`.

**Choosing an overload.** `runtime/function-call.ts` ranks with Swift's rules, cited from `include/swift/Sema/Score.h`, and throws "is ambiguous between" when they do not decide. Never add a preference Swift does not have; cite the rule for each one added.

### Libraries that are not Apple's

```bash
tswift Kit.swiftinterface libKit.dylib [More.swiftinterface libMore.dylib …] --out src/swift
```

(`codegen/cli-library.ts`) writes `Kit.ts`, to import as `tswift/SwiftUI` is, `Kit.library.ts`, which registers it with `swift.add`, and `Kit.client.dylib` when some of it is compiled into its callers. The library has to be built with `-enable-library-evolution -emit-module-interface`: **one without an interface cannot be called.** `bun run package … --library` puts it in an app. `tests/integration/own-swift-library.test.ts`.

## Objective-C (`generated/objc/`)

`packages/tswift/src/objc/fw-codegen-cli.ts` writes a file for each class and protocol of every framework that has any: 244 of 339, 24,333 classes and 3,751 protocols, 28,762 files.

```
generated/objc/
  _blocks.ts           ← the signatures of the blocks methods take and give
  _members.ts          ← which selectors are properties, for the runtime
  _methods.ts          ← what each class and protocol declares, for classes written in TypeScript
  <Framework>.ts       ← all of the framework, `tswift/objc/AppKit`
  <Framework>/
    _runtime.ts        ← `w`, which is `wrapObjCClass` for this framework, and what its
                         categories add to the classes of others (`declare module`)
    <Class>.ts         ← types, and one call of `w`
    protocols/<P>.ts   ← the type of an object that conforms, and `makeP`, which makes one
                         out of functions, typed as `P`
```

A class's file has only its own methods, and those of a superclass that is in no header; its interface extends that of its superclass, whichever framework that is in, and `class_getInstanceMethod` finds inherited methods.

**Types are the headers', encodings the runtime's** (`objc/api.ts`):

- **A method gives what the nearest declaration says**: the class's own, a superclass's, or that of a protocol one of them conforms to. Never what another class with the same selector says; what nothing declares is `{ _ptr } | null`. `id<P>` is P's interface, `NSArray<CLLocation>` a generic one, and `instancetype` is `this`.
- **What a header does not say can be nil is `| null`**, but for `init` and its like. An override that can be nil makes the superclass's result nullable too, since the object may be of the subclass.
- **An override whose type does not fit the superclass's keeps the superclass's**, as TypeScript has to accept one for the other. Where the two are not even of one kind (`-zone`, memory in `NSObject` and an object in Model I/O), the type is both.
- **A property is one in TypeScript**: `window.title = "…"`, `window.isVisible` by its getter's name. `setTitle` and `title()` are not there. Where a class and a superclass disagree whether something is a property, the one furthest up decides. `font:` beside a property `font` is `font_`. The runtime goes by the same rules, from `_members.ts` (`objc/members.ts`), also for `objc.X`.
- **What a category declares is there once a program imports anything of its framework**, as in Swift, and so is what it says a class conforms to: `NSURL` is an `NSPasteboardWriting` by AppKit (`adopted` in `declarations.ts`).
- **A class in no header** has those of its methods that some header declares, without types for their objects.
- **An argument is what the header says**, `null` where that can be nil, and a string wherever an `NSString` would do (`accepted` in `class-file.ts`). So is what a TypeScript function gives back to Objective-C. What an `id` method gave has to be made something first: `NSView.wrap(found)`, which checks nothing.
  - **Not what is in an array.** `NSArray<NSView>` accepts any `NSArray`: one made in TypeScript does not say what it holds, and Objective-C accepts that too. The same goes for a string where a class's own parameter is asked for (`NSMutableArray<NSNumber>.addObject("a")`).
  - **An object fits if it has the members**, as everywhere in TypeScript. One that adds none to `NSObject`, or only optional ones, accepts any object: 439 of 1,256 protocols, most delegates among them, and 188 of 6,144 classes.
  - **An override's own type stays if one of it and the superclass's can be used as the other**, and can be nil if either can (`Api.argument`). If not, it has the superclass's.
  - **Some classes conform to a protocol and are not one in TypeScript**: `MKTileOverlay` has as a property what `MKOverlay` has as a method, and `MPSCommandBuffer` passes on what the runtime does not list. Where the protocol is asked for, they are named beside it (`Api.unlike`): 32 classes, by 20 protocols.
  - What no header declares takes any object.
- **What Objective-C gives a TypeScript function is typed as a result is**: a delegate's method gets a `CLLocationManager` and an `NSArray<CLLocation>`, a block over an `NSArray<NSNumber>` an `NSNumber`. What it gives back is as strict as an argument.

**What a header declares is Clang's answer** (`objc/declarations.ts`, `objc/declarations.c`): `libclang`, which is in the Command Line Tools without its header, reads one file that imports every header of every framework with a module map, in four seconds, and each method is printed with its types encoded as the runtime does, but blocks with their signatures (`@?<v@?@Q>`) and structs in those with their fields. 82,889 methods. A framework whose header has an error there is read again by itself, and an error in a header that declares methods then throws. The blocks go to `_blocks.ts`, which `block-signature.ts` reads when a function is first passed as a block, so an app needs no SDK.

**Each framework is described by a process of its own** (`objc/introspect.ts`), because what the runtime lists depends on what else is loaded; the headers are read ONCE, and all files are written by the parent, as one framework's types name another's classes. One that fails fails the whole run. A public class whose code is in a private library belongs to the framework whose header declares it. A header that only includes another framework's passes its classes on (`passedOn`), and those files are re-exports. 44 classes are in headers and not on macOS; the run lists them.

**Not there, and why:** classes that are in no header and in the library of no public framework (7,629 were listed until December 2026, by the prefix of their names; `objc.TheClass` still finds one), and methods that no header declares, on a class that one does. `objc.X` calls those as well.

**A class in TypeScript can extend an Objective-C one** (`objc/subclass.ts`): `class Canvas extends NSView { drawRect(rect) { super.drawRect(rect); … } }`, and `Canvas.alloc().initWithFrame(…)` or `new Canvas()`. A class of Swift's that is one of Objective-C's too is extended as `asObjC(NSHostingView, NSView)`.

- **What it overrides is what a header declares**, from `_methods.ts` (2.8 MB, read when the first such class is made). Every other method is TypeScript's alone, though AppKit may have a private one of that name: `NSView` has a `cornerRadius`. One that a protocol lets the superclass leave out counts, without the word `override`, as its type is not in the superclass's.
- **A property is overridden with an accessor.** A field of that name would hide it, so it throws. `alloc`, `dealloc`, `retain` and their like throw too.
- **`super.name` is `objc_msgSendSuper`** to the class that the first one in TypeScript extends; between classes in TypeScript it is JavaScript's own.
- **An object is one TypeScript object**, with its fields and private fields, also where Objective-C gives it back or made it. `alloc` runs the constructor before the initializer; `new` runs `init` first, as `super()` does.
- **It lives as long as either side has it.** Asking for its address holds the TypeScript half; after each collection, that is let go for objects whose `retainCount` is 1, which is ours. So it takes two collections. A view that keeps a function which keeps the view is a cycle, as in Swift.
- **An initializer that fails frees it**: the TypeScript half that is left throws when it is used (`lost` in `runtime.ts`). `release()` only undoes a `retain()` from TypeScript, never the reference that its half has; for an object that raw calls gave you to own, `Canvas.wrap(address, "retained")`.
- **When its fields are gone, it is its superclass's**: what Objective-C calls while it deallocates one.
- **An object of a Swift class** is made by Swift's initializer and then given the subclass (`object_setClass`), as Key-Value Observing does. What the initializer itself calls is therefore not overridden. There is a class for each type of content.
- **Not there:** new selectors, for a target and action (a control's `sendAction_to` can be overridden, `examples/sketch/controls.ts`); protocols that the superclass does not conform to, for which there is `makeP`.

**A class in TypeScript can extend an `open` one of Swift's**, and override what only Swift has: `class Mine extends JSONEncoder { override encode(value) { … super.encode(value) … } }`. `new` makes one; `asObjC(NSHostingView, NSView)` overrides both kinds. It is the same `objc/subclass.ts`, as every Swift class is one of Objective-C's too, and what differs is behind `SwiftMembers`.

- **What can be overridden is in the catalog** (`open` on a function: the method descriptors `…Tq` of what is called, of a property's getter and setter, and of the coroutine for changing it in place). `swift_lookUpClassMethod` says where in the class's table that is; the new class has a table of its own, and `trampoline/method_entry.c` a piece of code for each override. Ten of Apple's classes are `open`. Five have something to override, 48 functions: the four coders and `NSHostingView`. `NSHostingController` and `NSHostingSceneRepresentation` have only an initializer of their own, and what else they override is Objective-C's. `ManagedBuffer`, `AnyLocation` and `AnyLocationBase` have no public initializer, so TypeScript has no `new` for them.
- **`super.name` calls the code of the class that the first one in TypeScript extends**, and not the dispatch symbol, which would find the override again.
- **A property is overridden with accessors**, and one without the other leaves the other as it is. In-place changes (`object.total += 1` in Swift) read with the getter and write with the setter.
- **What cannot be overridden throws when the class is first used, with the reason** (`closed` and `final` in the catalog): `final` members; `@objc open` ones, which Objective-C would go on calling the superclass's of; a result that is `some P`, whose type only Swift's compiler can make; a generic parameter that the method is not passed; an `async` method with more arguments than there are registers.
- **Initializers are not overridden**, and what Swift's initializer calls is the superclass's, as the object becomes one of the subclass after it.
- **A field that hides a member** is noticed right after `new`, and not in it: JavaScript makes fields when `super()` has returned.

**The call** is `objc/runtime.ts`: `class_getInstanceMethod`, `method_getTypeEncoding`, `parseEncoding`, and a `CFunction` for each kind of signature. A method that takes or gives a struct is called through `bs_swift_call`, which has every register, with `objc/c-abi.ts` to say which ones C uses. A struct is an object whose fields are named in `objc/struct-shapes.ts`, or `field0`, `field1`, … if it is not there, and can be passed as a list too.

**A call from Objective-C** is `objc/callback.ts`: every block and every method written in TypeScript is one kind of block (`trampoline/objc_callback.c`), whose entry saves all registers, and the function reads its arguments out of those by the type. `imp_implementationWithBlock` makes a method of one. `objc/implement.ts` makes the class for `makeP`.

- **It runs on the JavaScript thread and the caller waits** (`cross-thread.ts`), so it can give a result. It arrives in a program without an app too: bun's event loop is woken as well as CoreFoundation's. If the JavaScript thread itself waits for the calling thread, neither goes on.
- **An object that a function is given has its own reference** and can be kept. One that it gives is autoreleased on the caller's thread, or the caller's if the method is a `copy` or `init`.
- **An error thrown in one is printed**, and the caller gets zero or nil.
- **A block is let go when Objective-C lets go of it**, and its function with it. An object of `makeP` lives as long as the program, as a delegate's owner does not keep it.
- **A block that Objective-C gives is a function**: a completion handler that a delegate or another block is given (`decide(1n)`), or a property such as `completionBlock`. It keeps a copy of the block (`_Block_copy`, as one on its caller's stack would be gone), can be called at any time, and wants all of its arguments. Passed back to Objective-C it is the same block. Its type is the header's; for `makeP` it is in the method's encoding in the generated file (`@?<v@?q>`). **One that no header describes is still its address**, a `bigint`: blocks of protocols and classes that are in no header.
- **`makeP` takes the methods of P and of all protocols that it refines**, as the runtime has them. Those of `NSObject` are not among them: the object is one, and has them. So `description` or `isEqual:` cannot be written in TypeScript for one.

- **`alloc` does not call `init`.** Say `Cls.alloc().init()` or `Cls.alloc().initWithFrame_(…)`. An object that never had an initializer is leaked, not released: its `dealloc` reads what the initializer would have set. Calling anything else on one is a mistake that can crash much later.
- **`Cls.wrap(object, ownership?)`** gives an object, or its address, the methods of a class. The wrapper keeps a reference of its own, as whoever has an address is usually only lent the object. `"retained"` gives it one that the caller owns.
- **A wrapper's ownership is one record per wrapper**, never keyed by address: addresses are used again.
- **`setCoordinate`** can be `setCoordinate` or `setCoordinate:`; the one with as many arguments as were given is tried first.
- **Methods with `...`** are left out. `objcVarArgs(target, sel, fixed, variadic)`: up to 6 fixed arguments on arm64 and 4 on x86_64, where a variadic float is refused.
- **What an encoding does not describe** cannot cross: a vector or a matrix, which has none, and a struct with an array, a union or a bit-field in it. The generated files leave such a method out, a protocol's with the reason (37 in the SDK), and calling one through `objc.X`, or passing a function for such a block, throws.
- **Exceptions:** one that reaches bun kills it. `objcMsgSafe` (up to 6 integers or pointers) and `objcMsgSafeInvocation` (anything, about ten times slower) throw a JS error instead, from `trampoline/objc_safe.m`. `objcMsgSafeInvocationFull` gives a result of more than eight bytes whole.
- **No hand-written wrappers of Cocoa** in `packages/tswift/src/`: the generated classes are the API.

## What takes how long

`bun run codegen` takes about 50 seconds: Objective-C 18, Swift 32. The first run with an SDK takes 40 more, for the names C and Objective-C types have in Swift; they are kept in `generated/_imported/`. The native libraries take 80 seconds, and only when their sources or `codegen/` changed (`make`). Most of the Swift part is the compiler reading interfaces, which it does for all modules at once.

## Project structure

A workspace of Bun's: each folder below with a `package.json` is a package, and
`bun install` at the top links them.

```
packages/
  tswift/       the library, the only package that is published
    src/codegen/       what generates `generated/api/`, the client library and `tswift`'s output
    src/objc/          Objective-C: generator and runtime
    src/runtime/       calling Swift (runtime.md)
    src/swiftui/       views and models in TypeScript, and helpers for calls
    src/trampoline/    the native libraries' sources
    src/scene-app.ts   `launchScenes`      src/application.ts  events, `hostingView`
    src/value.ts       `SwiftValue`        src/native-library.ts  where the libraries are
    scripts/           what makes the above; `postinstall.ts` runs at `bun install`
    generated/         not in git
  package-app/     `@tswift/package-app`: makes a signed .app, compiled ahead of time
  fmt/             `@tswift/fmt`: what `bun fmt` runs here
examples/          `@examples/todo`, `chat` (a language model), `kitchen-sink` (99 views), `sketch` (AppKit alone) and `landmarks`
                   (`build.ts` makes the app from Apple's zip, which has the photographs its licence keeps
                   out of this repo)
tests/             `@tswift/tests` (testing.md)
benchmarks/        `@tswift/benchmarks`
```

- **A package imports another by its name**, `tswift`, and so do the examples their own files: `@examples/landmarks/Model/Landmark`. There is no alias to set up; `exports` in each `package.json` says what can be imported. `tests/harness/imports.test.ts` checks it.
- **What can be imported of the library:** `tswift` (`src/index.ts`), `tswift/SwiftUI` (`src/swiftui/index.ts`), `tswift/Foundation` and the other files of `generated/api/`, `tswift/objc` (`src/objc/index.ts`) and `tswift/objc/AppKit` or `…/AppKit/NSView` (`generated/objc/`). Everything in `src/` is under `tswift/internal/`, for the tests and for what `tswift` makes of another library; an app needs none of it.
- **Within the library, imports are relative**, as what is published has to work without this repository.
- **Generated code imports the library by a relative path**, and what `tswift` makes of another library by its name, as `tswift/internal/api/SwiftUI`: that is Apple's module alone, whose types it can add to.
- **A package sees only what its `package.json` lists**, as `bun install` gives each a `node_modules` of its own.

## What the old layer had and this has not

Until December 2026 there was another way to call Swift: a parser and mangler in TypeScript, and a named method for each initializer (`Text.initVerbatim`). It is deleted, and older than this repository. What it had goes by other names now:

| Then | Now |
|---|---|
| `generated/swiftui/Text`, `Text.initVerbatim("a")` | `generated/api/SwiftUI`, `Text({ verbatim: "a" })` |
| `view`, `createObservedView`, `createViewModifier` | `class … extends View`, `ViewModifier` |
| `observable`, `createObservableModel` | `class … extends Observable` |
| `createBinding`, `bind` | `this.state(…)`, `bind(model, "key")` |
| `defineApp` | `launchScenes` |
| `swift.import(name, path)` | `tswift`, above |
| `createKeyPath`, `readEnvironmentValue` | `keyPath`, `this.environmentValue("key")` |
| `callBareSwiftAsync…` | an `async` function gives a Promise |
| `createNamespace`, `withAnimation`, MapKit's factories | `this.namespace()`, the generated `withAnimation` and `MapKit` |
| `disposeBinding`, `DisposeScope` | nothing: Swift counts references to closures and bindings |

**Lost**, because only that layer could:

- **Libraries without a `.swiftinterface`**, whose signatures could be written out. Build them with library evolution.
- **Key paths of subscripts, optional chains and TypeScript classes**, which it put together from parts. The compiler makes all of ours; one of these would be a new kind of line for the client library, and for a TypeScript class there is nothing for the compiler to name.
- **`SwiftRuntime.shutdown()` and cancelling an async call.** Ending the process does the first; the second needs the task's handle, which `swift_async.c` does not keep.
- **`BUN_SWIFT_DEBUG`, `BUN_SWIFT_VERIFY`, `BUN_SWIFT_TRACK_MEMORY`.** `skippedFunctions` and the errors of `function-call.ts` say why something cannot be called; a crash needs a debugger.
- **Importing the package on Linux**, which had stubs.
