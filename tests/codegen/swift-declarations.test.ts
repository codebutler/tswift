/** The TypeScript declarations written for the catalog's functions. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Glob } from "bun";
import ts from "typescript";
import { OBJECT_PROTOCOLS } from "tswift/internal/codegen/swift-declarations";
import { swift } from "tswift/internal/swiftui/swift";
import { objectType } from "tswift/internal/swiftui/objects";

const swiftui = readFileSync(
  new URL("../../packages/tswift/generated/api/SwiftUI.ts", import.meta.url),
  "utf8",
);

describe("generated declarations", () => {
  test("what they say a TypeScript object conforms to, it does", () => {
    const type = objectType(class Landmark {});
    for (const protocol of OBJECT_PROTOCOLS)
      expect(swift.types.witness(type, protocol)).not.toBe(0n);
  });

  test("an argument's type reaches the closure that uses it", () => {
    expect(swiftui).toContain("onGeometryChange<T extends");
    expect(swiftui).toMatch(
      /navigationDestination<T extends [^>]+>\(arg: \{ for: Metatype<T> \}, arg1: \(value: Widened<T>\) => /,
    );
  });

  test("a parameter that is of a class and conforms to a protocol is both", () => {
    expect(swiftui).toContain(
      "(arg?: Metatype<__C.NSObject & __C.NSApplicationDelegate>): NSApplicationDelegateAdaptor;",
    );
  });

  // `Sequence.count(where:)`, but `Data.count` is a number.
  test("a protocol's function is `$name` where a protocol that refines it has a plain value of that name", () => {
    const stdlib = readFileSync(
      new URL("../../packages/tswift/generated/api/Swift.ts", import.meta.url),
      "utf8",
    );
    const sequence = /export interface Sequence\$<[\s\S]*?\n\}/.exec(stdlib)![0];
    expect(sequence).toContain("  $count(arg: { where:");
    expect(sequence).not.toMatch(/ count[(:<]/);
    expect(sequence).toMatch(/ dropFirst[(<]/);
  });

  test("what a protocol gives each type is of that type", () => {
    const stdlib = readFileSync(
      new URL("../../packages/tswift/generated/api/Swift.ts", import.meta.url),
      "utf8",
    );
    expect(stdlib).toMatch(
      /export interface AdditiveArithmetic\$Conformer<Self> \{\s+readonly zero: Self;/,
    );
    expect(stdlib).toMatch(
      /export type Int\$Static = [^;]*AdditiveArithmetic\$Conformer<number \| bigint>/,
    );
  });

  // `RawRepresentable` has a `hashValue` for those that are `Hashable`, and an
  // option set is not.
  test("what a protocol gives only with another protocol that has it is the other's", () => {
    const stdlib = readFileSync(
      new URL("../../packages/tswift/generated/api/Swift.ts", import.meta.url),
      "utf8",
    );
    const raw = /export interface RawRepresentable\$[\s\S]*?\n\}/.exec(stdlib)![0];
    expect(raw).not.toMatch(/ (hashValue|codingKey|hash|encode)\b/);
  });

  // `Collection` has a `subscript(_:)`, which is not `Animatable`'s to leave out.
  test("a member is another's only if it is spelled as that one is", () => {
    const layout = /export interface _ScrollableLayout extends [\s\S]*?\n\}/.exec(swiftui)![0];
    expect(layout).toContain("  subscript(): _ScrollView;");
  });

  // `AnimatablePair<Double, Double>.first` is a number.
  test("a result known only by a protocol can be a plain value that conforms", () => {
    const pair = /export interface AnimatablePair\$ [\s\S]*?\n\}/.exec(swiftui)![0];
    expect(pair).toContain("get first(): VectorArithmetic | number;");
    // Of these, none does.
    expect(swiftui).toMatch(/\): View;/);
    // A `StaticString` comes back as an object, which the protocol says better.
    expect(
      readFileSync(
        new URL("../../packages/tswift/generated/api/Swift.ts", import.meta.url),
        "utf8",
      ),
    ).not.toContain("| SwiftObject");
  });

  test("an enum's case that macOS does not have is not there", () => {
    const store = readFileSync(
      new URL("../../packages/tswift/generated/api/StoreKit.ts", import.meta.url),
      "utf8",
    );
    const result = /export interface ExternalPurchase\$NoticeResult\$Own [\s\S]*?\n\}/.exec(
      store,
    )![0];
    expect(result).toContain("readonly cancelled:");
    expect(result).not.toContain("readonly continued:");
  });

  test("a struct of C's in a module without a symbol graph has its fields", () => {
    const c = readFileSync(
      new URL("../../packages/tswift/generated/api/__C.ts", import.meta.url),
      "utf8",
    );
    expect(c).toMatch(/export interface _SwiftStdlibVersion \{ _value: number \| bigint;/);
  });

  // `bun compile` refuses the whole program for one that does.
  test("no function declares a type parameter it does not use", () => {
    const unused: string[] = [];
    const root = new URL("../../packages/tswift/generated/api/", import.meta.url).pathname;
    for (const name of new Glob("*.ts").scanSync(root)) {
      if (name === "_functions.ts") continue;
      const file = ts.createSourceFile(
        name,
        readFileSync(root + name, "utf8"),
        ts.ScriptTarget.Latest,
      );
      const visit = (node: ts.Node): void => {
        if (
          ts.isMethodSignature(node) ||
          ts.isCallSignatureDeclaration(node) ||
          ts.isConstructSignatureDeclaration(node)
        ) {
          const uses = new Map(node.typeParameters?.map((p) => [p.name.text, -1]));
          const count = (n: ts.Node): void => {
            if (ts.isIdentifier(n) && uses.has(n.text)) uses.set(n.text, uses.get(n.text)! + 1);
            ts.forEachChild(n, count);
          };
          if (uses.size > 0) count(node);
          for (const [parameter, n] of uses)
            if (n === 0) unused.push(`${name}: ${parameter} of ${node.getText(file).slice(0, 80)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(unused).toEqual([]);
  }, 30_000);
});
