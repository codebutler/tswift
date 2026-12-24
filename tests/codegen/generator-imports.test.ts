/** What generates code asks Apple's compilers what a declaration says: Swift's
 *  for an interface, Clang for a header. */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "../../packages/tswift");
const parse = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);

function reached(entries: readonly string[]): string[] {
  const found = new Set<string>();
  const visit = (file: string): void => {
    if (found.has(file)) return;
    found.add(file);
    const source = readFileSync(file, "utf8");
    // Without the imports of types, which `ts.preProcessFile` would list.
    const from = new Bun.Transpiler({ loader: "ts" }).scanImports(
      source.startsWith("#!") ? source.slice(source.indexOf("\n")) : source,
    );
    for (const { path } of from) {
      const next = `${resolve(dirname(file), path)}.ts`;
      if (path.startsWith(".") && existsSync(next)) visit(next);
    }
  };
  for (const entry of entries) visit(join(ROOT, entry));
  return [...found];
}

const GENERATORS = [
  "scripts/gen-function-catalog.ts",
  "scripts/build-client-library.ts",
  "src/codegen/cli-library.ts",
  "src/objc/fw-codegen-cli.ts",
];

/** Files whose regular expressions match something other than Swift or
 *  Objective-C, and what that is. */
const PATTERNS: Readonly<Record<string, string>> = {
  "src/codegen/cli-library.ts": "whether a flag's value is a module's name, or macOS",
  "src/codegen/client-library-build.ts": "the compiler's error messages, and names we made",
  "src/codegen/compiler-tree.ts":
    "a node of the compiler's JSON, which is not valid until it is gone",
  "src/codegen/function-catalog.ts": "whether a name is an operator",
  "src/codegen/imported-names.ts": "Clang's identifiers (USR)",
  "src/codegen/sdk.ts": "module maps and `.swiftoverlay` files",
  "src/codegen/swift-declarations.ts": "the TypeScript it writes",
  "src/codegen/swift-type.ts": "a line of `swift-demangle -expand`",
  "src/codegen/symbol-catalog.ts": "symbols in a `.tbd` file",
  "src/objc/encoding.ts": "digits of a type encoding",
  "src/objc/fw-codegen-cli.ts": "directory names",
  "src/objc/names.ts": "selectors",
};

/** What the generators open libraries with, which reads no Swift. */
const OTHER = ["src/runtime/"];

test("a generator with a regular expression says what it matches", () => {
  const files = reached(GENERATORS)
    .filter((file) => {
      let has = false;
      const visit = (node: ts.Node): void => {
        has ||=
          ts.isRegularExpressionLiteral(node) ||
          (ts.isNewExpression(node) && node.expression.getText() === "RegExp");
        ts.forEachChild(node, visit);
      };
      visit(parse(file));
      return has;
    })
    .map((file) => relative(ROOT, file))
    .filter((file) => !OTHER.some((dir) => file.startsWith(dir)));
  expect(files.sort()).toEqual(
    Object.keys(PATTERNS)
      .sort(),
  );
});

// It lists what the runtime has once a framework is loaded, and that library
// loads others.
test("the generator for Objective-C does not load the native library", () => {
  const files = reached(["src/objc/fw-codegen-cli.ts"]).map((file) => relative(ROOT, file));
  expect(files).toContain("src/objc/protocol-file.ts");
  expect(files).not.toContain("src/native-library.ts");
});
