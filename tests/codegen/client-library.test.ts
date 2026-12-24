/** Swift that calls what Apple ships only as source, for the library that has it compiled. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClientLibrarySource, type ClientSource } from "tswift/internal/codegen/client-library";
import { Declarations } from "tswift/internal/codegen/declarations";
import { ImportedNames } from "tswift/internal/codegen/imported-names";

// The compiler reads every interface below, at once, before the first test.
setDefaultTimeout(60_000);

const interfaces = new Map<string, string>();
let library: ClientLibrarySource;

/** What every interface here can use. */
const COMMON = `import Swift
import _Concurrency
public protocol P { }
public protocol Style { }
public protocol View { }
public struct Quiet : P {
  public init()
}
public struct Length {
  public static var infinity: Self { get }
}
public struct Alignment {
  public static var center: Self { get }
}
`;

/** A test of what an interface needs functions for. */
function swift(title: string, body: string, check: (made: ClientSource) => void): void {
  const module = `M${interfaces.size}`;
  interfaces.set(
    module,
    `// swift-interface-format-version: 1.0
// swift-module-flags: -enable-library-evolution -language-mode 5 -O -module-name ${module}
${COMMON}${body}
`,
  );
  test(title, () => {
    const { lines, defaults, paths, types, refused, imports } = library.source(module);
    const shown = (s: string): string => s.replaceAll(`${module}::`, "M::");
    check({
      lines: lines.map((l) => ({ ...l, ways: l.ways.map(shown) })),
      defaults,
      paths,
      types,
      refused,
      imports: imports.map((i) => i.replace(module, "M")),
    });
  });
}

const dir = mkdtempSync(join(tmpdir(), "client-library-"));
beforeAll(async () => {
  for (const [name, text] of interfaces) writeFileSync(join(dir, `${name}.swiftinterface`), text);
  const imported = new ImportedNames(new Map());
  const declarations = await Declarations.read([...interfaces.keys()], imported, (module) =>
    interfaces.has(module) ? join(dir, `${module}.swiftinterface`) : null,
  );
  // What the compiler would say of these modules' own properties and protocols.
  const own = {
    some: () => undefined,
    primary: (usr: string) => (usr.endsWith("6SourceP") ? ["Element", "Failure"] : undefined),
  };
  library = await ClientLibrarySource.read(declarations, imported, own);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const calls = ({ lines }: ClientSource): string[] =>
  lines.flatMap((l) => (l.calls === null ? [] : [l.ways[0]!]));
const defaults = ({ lines, defaults: made }: ClientSource): string[] =>
  [...new Set(made.map((d) => d.wrapper))].map((i) => lines[i]!.ways[0]!);
/** All the ways to write what gives the one default there is. */
const waysOfDefault = ({ lines, defaults: [made] }: ClientSource): readonly string[] =>
  lines[made!.wrapper]!.ways;
const paths = ({ lines, paths: made }: ClientSource): (readonly string[])[] =>
  made.map((p) => lines[p.wrapper]!.ways);
/** Without the number each function has. */
const plain = (texts: readonly string[]): string[] =>
  texts.map((t) => t.replaceAll(/bs\d+/g, "bs"));

describe("key paths", () => {
  swift(
    "each property a value has is one, what a protocol asks for too",
    `@available(macOS 15.0, *)
public struct Box<T> {
  public var value: T
  public static var empty: Box<T> { get }
  @available(macOS, unavailable)
  public var no: Swift.Int
}
public protocol Named {
  associatedtype Name
  var name: Self.Name { get }
  static var kind: Swift.Int { get }
  func f()
}
extension Named where Self.Name == Swift.Int {
  public var \`default\`: Swift.Int { get }
}
public var global: Swift.Int`,
    (made) => {
      expect(plain(paths(made).map((ways) => ways[0]!))).toEqual([
        "extension M::Box { public static func bs() -> PartialKeyPath<Self> { return \\Self.`value` } }",
        "extension M::Named { public static func bs() -> PartialKeyPath<Self> { return \\Self.`name` } }",
        "extension M::Named where Self.Name == Swift::Int { public static func bs() -> PartialKeyPath<Self> { return \\Self.`default` } }",
      ]);
      expect(made.lines[made.paths[0]!.wrapper]!.introduced).toBe("15.0");
    },
  );

  swift(
    "what a protocol asks for and what an extension gives for it are one",
    `public protocol Named {
  var name: Swift.Int { get }
}
extension Named {
  public var name: Swift.Int { get }
}`,
    (made) => {
      expect(new Set(made.paths.map((p) => p.wrapper)).size).toBe(1);
      expect(new Set(made.paths.map((p) => p.of)).size).toBe(2);
    },
  );

  swift(
    "a class that can be inherited from has to be named",
    `open class Window<Content> {
  open var title: Swift.String { get set }
}`,
    (made) => {
      expect(plain(paths(made)[0]!)).toEqual([
        "extension M::Window { public static func bs() -> PartialKeyPath<Self> { return \\Self.`title` } }",
        "extension M::Window { public static func bs() -> PartialKeyPath<M::Window<Content>> { return \\M::Window<Content>.`title` } }",
        "extension M::Window { public static func bs() -> KeyPath<M::Window<Content>, Swift::String> { return \\M::Window<Content>.`title` } }",
      ]);
    },
  );

  // Its name alone is `any Named`, whose paths are others.
  swift(
    "a protocol is never named",
    "public protocol Named {\n  var name: Swift.Int { get }\n}",
    (made) => {
      expect(paths(made)).toEqual([
        [
          "extension M::Named { public static func bs0() -> PartialKeyPath<Self> { return \\Self.`name` } }",
        ],
      ]);
    },
  );

  swift(
    "a type of any number of others has none",
    `public struct Tuple<each Content> {
  public var value: (repeat each Content)
}
extension Tuple {
  public var description: Swift.String { get }
}`,
    (made) => {
      expect(paths(made)).toEqual([]);
    },
  );
});

describe("functions with no symbol", () => {
  swift(
    "a method calls the one it stands for, inside the same extension",
    `@available(macOS 15.0, *)
extension View where Self : P {
  @_alwaysEmitIntoClient nonisolated public func tint<S>(_ style: S, amount count: Swift.Int = 3) -> some View where S : Style {
    self
  }
}`,
    (made) => {
      expect(calls(made)).toEqual([
        "extension M::View where Self: M::P { nonisolated public func bs0<S>(_ p0: S, _ p1: Swift::Int) -> some M::View where S: M::Style { return self.`tint`(p0, amount: p1) } }",
      ]);
      expect(made.lines[0]!.introduced).toBe("15.0");
    },
  );

  swift(
    "an initializer gives what it makes, and a property its value",
    `@frozen public struct Box<T> {
  public var value: T
  @_alwaysEmitIntoClient public init?(_ value: T) { self.value = value }
  @_alwaysEmitIntoClient public static var empty: Swift.Int {
    get { 1 }
  }
  @_alwaysEmitIntoClient public var next: T {
    get async throws { value }
  }
}`,
    (made) => {
      expect(plain(calls(made))).toEqual([
        "extension M::Box { public static func bs(_ p0: T) -> Self? { return Self(p0) } }",
        "extension M::Box { public static func bs() -> Swift::Int { return Self.`empty` } }",
        "extension M::Box { public func bs() async throws -> T { return try await self.`next` } }",
      ]);
    },
  );

  swift(
    "arguments that cannot simply be passed on",
    `@_alwaysEmitIntoClient public func f<each T>(_ a: inout Swift.Int, for b: @autoclosure () throws -> Swift.Int, _ c: repeat each T) throws {
}`,
    (made) => {
      expect(calls(made)).toEqual([
        "public func bs0<each T>(_ p0: inout Swift::Int, _ p1: @autoclosure () throws -> Swift::Int, _ p2: repeat each T) throws { return try M::`f`(&p0, for: p1(), repeat each p2) }",
      ]);
    },
  );

  // Passing the tuple itself on sends Swift 6.4.4's SILGen into a loop.
  swift(
    "a tuple of a parameter pack is written out again",
    `public struct Tuple<each Content> { }
extension Tuple {
  @_alwaysEmitIntoClient public func put(_ value: (repeat each Content)) { }
}`,
    (made) => {
      expect(calls(made)).toEqual([
        "extension M::Tuple { public func bs0(_ p0: (repeat each Content)) { return self.`put`((repeat each p0)) } }",
      ]);
    },
  );

  swift(
    "an operator is written as one",
    `public struct Mask {
  @_alwaysEmitIntoClient public static func & (lhs: Mask, rhs: Mask) -> Mask { lhs }
  @_alwaysEmitIntoClient prefix public static func ~ (x: Mask) -> Mask { x }
  @_alwaysEmitIntoClient public static func += (lhs: inout Mask, rhs: Mask) { }
}`,
    (made) => {
      expect(calls(made)).toEqual([
        "extension M::Mask { public static func bs0(_ p0: M::Mask, _ p1: M::Mask) -> M::Mask { return p0 & p1 } }",
        "extension M::Mask { public static func bs1(_ p0: M::Mask) -> M::Mask { return ~p0 } }",
        "extension M::Mask { public static func bs2(_ p0: inout M::Mask, _ p1: M::Mask) { return p0 += p1 } }",
      ]);
    },
  );

  swift(
    "a name in any alphabet, or a keyword",
    `public struct Region {
  @_alwaysEmitIntoClient public static var curaçao: Swift.Int {
    get { 1 }
  }
  @_alwaysEmitIntoClient public static func \`in\`(å: Swift.Int, \`inout\`: Swift.Int) { }
}`,
    (made) => {
      expect(calls(made)).toEqual([
        "extension M::Region { public static func bs0() -> Swift::Int { return Self.`curaçao` } }",
        "extension M::Region { public static func bs1(_ p0: Swift::Int, _ p1: Swift::Int) { return Self.`in`(å: p0, `inout`: p1) } }",
      ]);
    },
  );

  swift(
    "a class need not have an initializer its subclasses share",
    `public class Bundle { }
extension Bundle {
  @_alwaysEmitIntoClient convenience public init?(handle: Swift.Int) { return nil }
}`,
    (made) => {
      expect(made.lines[0]!.ways[1]).toBe(
        "extension M::Bundle { public static func bs0(_ p0: Swift::Int) -> M::Bundle? { return M::Bundle(handle: p0) } }",
      );
    },
  );

  swift(
    "what gives a value that cannot be copied can be called for one that can",
    `public struct Pointer<Pointee> : ~Swift.Copyable where Pointee : ~Swift.Copyable { }
extension Pointer where Pointee : ~Swift.Copyable {
  @_alwaysEmitIntoClient public func visit<R>(_ body: (borrowing Pointee) -> R) where R : ~Swift.Copyable { }
}`,
    (made) => {
      expect(made.lines[0]!.ways).toEqual([
        "extension M::Pointer where Pointee: ~Swift::Copyable { public func bs0<R>(_ p0: (borrowing Pointee) -> R) where R: ~Swift::Copyable { return self.`visit`(p0) } }",
        "extension M::Pointer { public func bs0<R>(_ p0: (borrowing Pointee) -> R) { return self.`visit`(p0) } }",
      ]);
    },
  );

  // A symbol says `consuming` and `__owned` alike, and nothing at all of the
  // first two functions' argument.
  swift(
    "who owns an argument is said in the words of the declaration",
    `public class Object { }
@_alwaysEmitIntoClient public func a(_ x: __shared sending Object) { }
@_alwaysEmitIntoClient public func b(_ x: borrowing Object) { }
@_alwaysEmitIntoClient public func c(_ x: __owned sending Object) { }
@_alwaysEmitIntoClient public func d(_ x: consuming Object) { }`,
    (made) => {
      expect(calls(made)).toEqual([
        "public func bs0(_ p0: __shared sending M::Object) { return M::`a`(p0) }",
        "public func bs1(_ p0: borrowing M::Object) { return M::`b`(p0) }",
        "public func bs2(_ p0: __owned sending M::Object) { return M::`c`(consume p0) }",
        "public func bs3(_ p0: consuming M::Object) { return M::`d`(consume p0) }",
      ]);
    },
  );

  // `rethrows` and `throws` are called alike.
  swift(
    "one that throws what its argument does",
    "@_alwaysEmitIntoClient public func f(_ a: () throws -> Swift.Int) rethrows -> Swift.Int { 1 }",
    (made) => {
      expect(calls(made)).toEqual([
        "public func bs0(_ p0: () throws -> Swift::Int) throws -> Swift::Int { return try M::`f`(p0) }",
      ]);
    },
  );

  swift(
    "any of a protocol with what its associated types are",
    `public protocol Source<Element, Failure> {
  associatedtype Element
  associatedtype Failure
}
@_alwaysEmitIntoClient public func f(_ a: any Source<Swift.Int, Swift.String>, _ b: any P & Style) { }`,
    (made) => {
      expect(calls(made)).toEqual([
        "public func bs0(_ p0: any M::Source<Swift::Int, Swift::String>, _ p1: any M::P & M::Style) { return M::`f`(p0, p1) }",
      ]);
    },
  );

  swift(
    "isolation is said, and not beside a parameter that says it",
    `@_alwaysEmitIntoClient nonisolated(nonsending) public func f() async { }
@_alwaysEmitIntoClient public func g(_ a: isolated (any _Concurrency.Actor)?) async { }
@_Concurrency.MainActor @_alwaysEmitIntoClient public func h() { }`,
    (made) => {
      expect(calls(made)).toEqual([
        "nonisolated(nonsending) public func bs0() async { return await M::`f`() }",
        "public func bs1(_ p0: isolated Swift::Optional<any Swift::Actor>) async { return await M::`g`(p0) }",
        "@Swift::MainActor public func bs2() { return M::`h`() }",
      ]);
      expect(made.imports).toEqual(["M", "Swift", "_Concurrency"]);
    },
  );

  swift(
    "what has a symbol, is not public or is not on macOS is left out",
    `public struct V {
  @inlinable public func a() { }
  @_alwaysEmitIntoClient internal func b() { }
  @available(macOS, unavailable)
  @_alwaysEmitIntoClient public func c() { }
}`,
    (made) => {
      expect(made.lines).toEqual([]);
    },
  );

  swift(
    "a condition the compiler does not meet leaves out what is in it",
    `#if compiler(>=5.3)
@_alwaysEmitIntoClient public func f<Name>(_ a: Name) { }
#else
@_alwaysEmitIntoClient public func f<Other>(_ a: Other) { }
#endif`,
    (made) => {
      expect(calls(made)).toEqual(["public func bs0<Name>(_ p0: Name) { return M::`f`(p0) }"]);
    },
  );
});

describe("default arguments", () => {
  swift(
    "one that is a literal needs no code",
    'public func f(a: Swift.Int = 0, b: Swift.Bool = true, c: Swift.String? = nil, d: Swift.String = "x", e: Swift.Double = -1.5)',
    (made) => {
      expect(made.defaults).toEqual([]);
    },
  );

  swift(
    "one says what the interface does",
    `public func f<S>(_ s: S, in bounds: Swift.Range<Swift.Int> = 0..<1, type: S.Type = S.self, text: Swift.String? = Swift.String("a \\" )"), on: Swift.Int = max(1,
    2)) where S : P`,
    (made) => {
      expect(defaults(made)).toEqual([
        "public func bs0() -> Swift::Range<Swift::Int> { return 0..<1 }",
        "public func bs1<S>() -> S.Type where S: M::P { return S.self }",
        'public func bs2() -> Swift::Optional<Swift::String> { return Swift.String("a \\" )") }',
        "public func bs3() -> Swift::Int { return max(1, 2) }",
      ]);
      expect(made.defaults.map((d) => [d.parameter, d.value])).toEqual([
        [1, "0..<1"],
        [2, "S.self"],
        [3, 'Swift.String("a \\" )")'],
        [4, "max(1, 2)"],
      ]);
    },
  );

  swift(
    "the same value of the same type is written once",
    `public struct S {
  public init(alignment: Alignment = .center)
  public func g(alignment: Alignment = .center)
}`,
    (made) => {
      expect(defaults(made)).toEqual(["public func bs0() -> M::Alignment { return .center }"]);
      expect(new Set(made.defaults.map((d) => d.of)).size).toBe(2);
    },
  );

  swift(
    "an enum case's values have them too",
    `public enum Size {
  case fixed(Length)
  case flexible(minimum: Swift.Int = 10, maximum: Length = .infinity)
}`,
    (made) => {
      expect(defaults(made)).toEqual(["public func bs0() -> M::Length { return .infinity }"]);
    },
  );

  swift(
    "a way says which of the function's parameters it has",
    "public func f<S, T>(_ s: S, seed: T.Type = T.self) where T : P",
    (made) => {
      expect(made.lines[0]!.ways).toEqual([
        "public func bs0<T>() -> T.Type where T: M::P { return T.self }",
        "public func bs0() -> (some M::P).Type { return T.self }",
        "public func bs0<S, T>(_: S.Type, _: T.Type) -> T.Type where T: M::P { return T.self }",
      ]);
      expect(made.defaults[0]!.generics).toEqual([[1], [], [0, 1]]);
    },
  );

  // They are one function here, and `T` is not the same one of each.
  swift(
    "which parameters those are is said of each function that has the default",
    `public func f<T>(_ a: T = .init()) where T : Swift.RangeReplaceableCollection
public func g<T>(_ a: T = .init()) where T : Swift.RangeReplaceableCollection
public func h<S, T>(_ s: S, _ a: T = .init()) where T : Swift.RangeReplaceableCollection`,
    (made) => {
      expect(made.defaults.map((d) => d.generics[0])).toEqual([[0], [0], [1]]);
      expect(made.defaults[0]!.wrapper).toBe(made.defaults[1]!.wrapper);
    },
  );

  swift(
    "one is only on the systems its function is on",
    `@available(macOS 15.0, *)
public struct S {
  @available(macOS 26.0, *)
  public func g(a: Alignment = .center)
}`,
    (made) => {
      expect(made.lines[0]).toEqual({
        calls: null,
        introduced: "26.0",
        ways: ["public func bs0() -> M::Alignment { return .center }"],
      });
    },
  );

  swift(
    "one whose function says what a parameter of the type is",
    `public struct Storage<Value> {
  public init(_ key: Swift.String, value: Value = Quiet()) where Value == Quiet
}`,
    (made) => {
      expect(waysOfDefault(made)[0]).toBe("public func bs0() -> M::Quiet { return Quiet() }");
    },
  );

  swift(
    "one that is for where it is called from",
    "public func f(on b: isolated (any _Concurrency.Actor)? = #isolation)",
    (made) => {
      expect(defaults(made)).toEqual([
        "public func bs0() -> Swift::Optional<any Swift::Actor> { return #isolation }",
      ]);
    },
  );

  swift(
    "one can be a type that decides what the parameter is",
    "public func f<ID>(for: ID.Type = Quiet.self)",
    (made) => {
      expect(waysOfDefault(made).slice(1)).toEqual([
        "public func bs0() -> (some Any).Type { return Quiet.self }",
        "public func bs0<ID>(_: ID.Type) -> ID.Type { return Quiet.self }",
      ]);
    },
  );

  swift(
    "one that decides what a parameter of the function is",
    `public struct Pair<Label> { }
extension Style where Self == Quiet2 {
  public static var foreground: Quiet2 { get }
}
public struct Quiet2 : Style { }
extension Pair {
  public func fill<S>(_ s: S = .foreground) where S : Style
}`,
    (made) => {
      expect(waysOfDefault(made).slice(1)).toEqual([
        "public func bs0() -> some M::Style { return .foreground }",
        "extension M::Pair { public static func bs0() -> some M::Style { return .foreground } }",
        "extension M::Pair { public static func bs0<S>(_: S.Type) -> S where S: M::Style { return .foreground } }",
      ]);
    },
  );

  // Outside the type, the name would be of another one.
  swift(
    "one that names a type there are two of stays where it is",
    `public struct Pair<Label> where Label : P {
  public struct Quiet : P {
    public init()
  }
  public init(label: () -> Label = { Quiet() })
}`,
    (made) => {
      expect(waysOfDefault(made).filter((w) => w.startsWith("public func"))).toEqual([]);
    },
  );

  swift(
    "one that is used by calling it",
    "public func f(_ a: @autoclosure () -> Swift.String = Swift.String())",
    (made) => {
      expect(defaults(made)).toEqual([
        "public func bs0() -> Swift::String { return Swift.String() }",
      ]);
    },
  );

  swift(
    "a type's own parameter is not a type anywhere else",
    `public struct Reader<Value> {
  public init(_ t: Value.Type = Value.self)
}`,
    (made) => {
      expect(waysOfDefault(made)[0]).toBe(
        "extension M::Reader { public static func bs0() -> Value.Type { return Value.self } }",
      );
    },
  );

  swift(
    "one that decides what the parameter is can also be of an unnamed type",
    `public struct Pair<Label> where Label : P {
  public init(label: () -> Label = { Quiet() })
}`,
    (made) => {
      expect(waysOfDefault(made).slice(1)).toEqual([
        "public func bs0() -> () -> some M::P { return { Quiet() } }",
        "extension M::Pair { public static func bs0() -> () -> some M::P { return { Quiet() } } }",
        "public func bs0() -> some Any { return { Quiet() } }",
        "extension M::Pair { public static func bs0() -> some Any { return { Quiet() } } }",
      ]);
    },
  );

  swift(
    "one can name what is beside its type",
    `public struct Context {
  public struct Options {
    public init()
  }
  public struct Filter {
    public static func blur(options: Context.Options = Options()) -> Swift.Int
  }
}`,
    (made) => {
      expect(waysOfDefault(made)).toEqual([
        "extension M::Context.Filter { public static func bs0() -> M::Context.Options { return Options() } }",
        "extension M::Context { public static func bs0() -> M::Context.Options { return Options() } }",
      ]);
    },
  );

  swift(
    "one whose type is generic has what the type needs of the signature",
    `public struct Seq<Element> { }
extension Seq where Element : P {
  public func f<T, U>(_ u: U, value: T.Type = T.self, by: @escaping (Element) -> Swift.Bool = { _ in true }) where T : Style, U : P
}`,
    (made) => {
      expect(defaults(made)).toEqual([
        "extension M::Seq where Element: M::P { public static func bs0<T>() -> T.Type where T: M::Style { return T.self } }",
        "extension M::Seq where Element: M::P { public static func bs1() -> (Element) -> Swift::Bool { return { _ in true } } }",
      ]);
    },
  );
});
