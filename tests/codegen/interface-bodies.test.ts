/** Giving the functions of an interface bodies, so the compiler lowers them. */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interfaceTree } from "tswift/internal/codegen/compiler-tree";
import { compiledFunctions, withBodies } from "tswift/internal/codegen/interface-bodies";

const HEAD =
  "// swift-interface-format-version: 1.0\n// swift-module-flags: -module-name bodies -swift-version 5\n";
const NEVER = "{ while true { } }";
const ANY = "{ while true { }; return _bsAny() }";

function written(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "bodies-")), "bodies.swiftinterface");
  writeFileSync(path, HEAD + text);
  return path;
}
const bodies = async (text: string): Promise<string> =>
  withBodies(await interfaceTree(written(text)))
    .toString("utf8")
    .slice(HEAD.length)
    .split("\n@_unsafeNonescapableResult")[0]!;

describe.if(process.platform === "darwin")("withBodies", () => {
  test("a function, an initializer and an accessor without a body get one", async () => {
    expect(
      await bodies(
        "public struct S {\n  public init(_ x: Swift::Int)\n  public func f() -> Swift::Int\n  public var p: Swift::Int {\n    get\n    set\n  }\n  public subscript(i: Swift::Int) -> Swift::Int {\n    get\n  }\n}\npublic func g()",
      ),
    ).toBe(
      `public struct S {\n  public init(_ x: Swift::Int) ${NEVER}\n  public func f() -> Swift::Int ${ANY}\n  public var p: Swift::Int {\n    get ${ANY}\n    set ${NEVER}\n  }\n  public subscript(i: Swift::Int) -> Swift::Int {\n    get ${ANY}\n  }\n}\npublic func g() ${ANY}`,
    );
  });

  test("what has a body, what is stored, and a protocol's requirements are left alone", async () => {
    const text =
      'public protocol P {\n  func f()\n  var p: Swift::Int { get }\n}\n@frozen public struct S {\n  public var stored: Swift::Int\n  @inlinable public func g(_ s: Swift::String = "}{") {\n    h({\n      "\\(s) {"\n    })\n  }\n  @usableFromInline\n  internal func h(_ f: () -> Swift::String) { }\n  @inlinable public var q: Swift::Int {\n    get { 2 }\n  }\n}';
    expect(await bodies(text)).toBe(text);
  });

  test("an opaque result comes from a copy, which says the same and has no body", async () => {
    const text =
      "public protocol P<A> {\n  associatedtype A\n}\nextension P {\n  public func f<Q>(_ q: Q, of n: inout Swift::Int, _ more: Swift::Int...) -> some bodies::P<Q> where Q : bodies::P\n  public static var body: some bodies::P {\n    get\n  }\n}";
    const made = await bodies(text);
    expect(made).toContain(
      "where Q : bodies::P { return _bs0(q, of: &n) }\n@available(macOS, unavailable) public func _bs0<Q>(_ q: Q, of n: inout Swift::Int, _ more: Swift::Int...) -> some bodies::P<Q> where Q : bodies::P\n",
    );
    expect(made).toContain(
      "get { return _bs1 }\n  }\n@available(macOS, unavailable) public static var _bs1: some bodies::P { get }\n",
    );
  });
});

describe.if(process.platform === "darwin")("a subscript that is some type", () => {
  test("comes from a copy with one more argument", async () => {
    const made = await bodies(
      "public protocol P {\n}\npublic struct S {\n  public subscript<K>(k: K, of n: Swift::Int) -> some bodies::P where K : bodies::P {\n    get\n  }\n}",
    );
    expect(made).toContain(
      "get { return self[_bs0: 0, k, of: n] }\n  }\n@available(macOS, unavailable) public subscript<K>(_bs0 _: Swift::Int, k: K, of n: Swift::Int) -> some bodies::P where K : bodies::P { get }\n",
    );
  });
});

describe.if(process.platform === "darwin")("compiledFunctions", () => {
  test("gives each function's symbol the type the compiler gives it", async () => {
    const path = written(
      "public protocol P<A> {\n  associatedtype A\n}\n@_hasMissingDesignatedInitializers public class Box<T> {\n}\npublic struct S<U> {\n  public func f<Q>(_ q: Q) where Q : bodies::P\n  public static func from(_ box: bodies::Box<U>)\n  public var some: some bodies::P<U> {\n    get\n  }\n}",
    );
    const found = await compiledFunctions(path, await interfaceTree(path));
    const named = (part: string): string[] =>
      [...found]
        .filter(([symbol]) => symbol.includes(part))
        .map(([, ir]) => ir);
    expect(named("1f")).toEqual(["swiftcc void (ptr noalias %0, ptr %U, ptr %Q, ptr %Q.P)"]);
    // What `U` is, the box says.
    expect(named("4from")).toEqual(["swiftcc void (ptr %0)"]);
    expect(named("4some")).toHaveLength(1);
  });
});
