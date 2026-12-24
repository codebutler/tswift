/** The compiler's own reading of an interface. */
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interfaceOf } from "tswift/internal/codegen/api-frameworks";
import { moduleOf, systemOf } from "tswift/internal/codegen/cli-library";
import {
  genericNames,
  interfaceFlags,
  interfaceTree,
  withFeaturesOf,
  type DeclNode,
} from "tswift/internal/codegen/compiler-tree";

// The first run has to compile the modules an interface imports.
setDefaultTimeout(60_000);

const dir = mkdtempSync(join(tmpdir(), "compiler-tree-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HEAD =
  "// swift-interface-format-version: 1.0\n// swift-module-flags: -target arm64e-apple-macos27.2 -enable-library-evolution -language-mode 5 -O -enable-experimental-feature LifetimeDependence -module-name Sample\nimport Swift\n";
async function read(name: string, body: string): Promise<readonly DeclNode[]> {
  const path = join(dir, `${name}.swiftinterface`);
  writeFileSync(path, HEAD + body);
  return (await interfaceTree(path)).items;
}
const nameOf = (d: DeclNode): string | undefined => d.name?.base_name.name;

test("a declaration has its symbol, its types and its generic signature", async () => {
  const items = await read(
    "plain",
    "public func māori<T>(_ a: T, b: Swift.Int = 1 + 2) -> Swift.Bool where T : Swift.Hashable\n",
  );
  const fn = items.find((d) => nameOf(d) === "māori")!;
  expect(fn.usr).toStartWith("s:6Sample");
  expect(fn.result).toBe("$sSbD");
  expect(fn.generic_signature?.generic_reqs?.map((r) => r.protocol)).toContain("s:SH");
  expect(fn.params?.params?.map((p) => p.default_arg !== undefined)).toEqual([false, true]);
});

test("conditions are decided with the interface's own flags", async () => {
  const items = await read(
    "conditional",
    `#if compiler(>=5.3) && $LifetimeDependence
public func taken()
#else
public func other()
#endif
`,
  );
  expect(items.map(nameOf)).toContain("taken");
  expect(items.map(nameOf)).not.toContain("other");
});

test("an interface the compiler refuses is an error that says why", async () => {
  await expect(read("wrong", "public func f(_: NoSuchType)\n")).rejects.toThrow("NoSuchType");
});

test("reads past an attribute that breaks the compiler's tree", async () => {
  const items = await read(
    "specialized",
    `@_specialize(exported: false, kind: partial, where @_noMetadata T : AnyObject)
public func māori<T>(_ a: T)
public func after(b: Swift.Int)
`,
  );
  expect(items.map(nameOf)).toEqual(expect.arrayContaining(["māori", "after"]));
  expect(items.find((d) => nameOf(d) === "after")!.name!.args).toEqual(["b"]);
});

// The parser prints no names for an extension of a type it finds, nor anything
// of a condition, and types with attributes break what it prints.
test("generic parameters have the names the interface gives them", async () => {
  const path = join(dir, "names.swiftinterface");
  writeFileSync(
    path,
    `${HEAD}#if compiler(>=5.3)
public struct Box<Content, each Rest> {
  public typealias Body = @Sendable (Content) -> Swift.Void
  @inlinable public func map<Mapped>(_ f: (Content) -> Mapped) -> Mapped {
    let g: @Sendable (Swift.Int) -> Swift.Int = { $0 }
    fatalError()
  }
}
#else
public struct Box<Other> {
}
#endif
extension Box {
  @_specialize(exported: false, kind: partial, where @_noMetadata Kind : AnyObject)
  public func other<Kind>(_ kind: Kind)
}
`,
  );
  const tree = await interfaceTree(path);
  const names = await genericNames(path, tree);
  const at = (text: string) => names.get(tree.source.indexOf(text));
  expect(at("struct Box<Content")).toEqual([{ name: "Content" }, { name: "Rest", isPack: true }]);
  expect(at("func map")).toEqual([{ name: "Mapped" }]);
  expect(at("func other")).toEqual([{ name: "Kind" }]);
  expect(at("struct Box<Other")).toBeUndefined();
});

// The parser's tree has the type of a `let` parameter looked up. Whether what is
// found is visible is decided from the file's imports, which nothing has read by
// then, so the compiler goes by what was in that memory before. It is seldom
// harmful, and always when memory is filled as it is freed.
test("reading names does not depend on what was in the compiler's memory", async () => {
  const path = join(dir, "values.swiftinterface");
  writeFileSync(
    path,
    "// swift-interface-format-version: 1.0\n// swift-module-flags: -target arm64e-apple-macos27.2 -enable-library-evolution -parse-stdlib -module-name Swift\n" +
      "public struct Int {}\npublic struct Row<let count : Swift.Int, Element> {}\n",
  );
  const read = `const { genericNames, interfaceTree } = await import(${JSON.stringify(join(import.meta.dir, "../../packages/tswift/src/codegen/compiler-tree"))});
const names = await genericNames(${JSON.stringify(path)}, await interfaceTree(${JSON.stringify(path)}));
console.log(JSON.stringify([...names.values()]));`;
  const run = Bun.spawn([process.execPath, "-e", read], {
    env: { ...process.env, MallocScribble: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [printed, said, status] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  expect({ status, said }).toEqual({ status: 0, said: "" });
  expect(JSON.parse(printed)).toEqual([[{ name: "count" }, { name: "Element" }]]);
});

test("flags leave out the target, which is this SDK's, and keep quoted ones whole", () => {
  expect(
    interfaceFlags(
      '// swift-module-flags: -target a -target-variant b -O -package-name "Two Words" -module-name M\n',
    ),
  ).toEqual(["-package-name", "Two Words", "-module-name", "M"]);
});

test("a flag the compiler does not write in an interface is refused", () => {
  for (const flag of ["-load-plugin-library", "-plugin-path", "-Xcc", "-o", "/tmp/other.swift"]) {
    expect(() => interfaceFlags(`// swift-module-flags: -module-name M ${flag} /tmp/x\n`)).toThrow(
      flag,
    );
  }
  expect(() => interfaceFlags("// swift-module-flags: -module-name @/tmp/more\n")).toThrow(
    "no value for it",
  );
  expect(() => interfaceFlags("// swift-module-flags: -module-name\n")).toThrow("no value for it");
  expect(() =>
    interfaceFlags(
      "// swift-module-flags: -module-name M\n// swift-module-flags: -module-name N\n",
    ),
  ).toThrow("2 lines");
  // The value of a flag, whatever it looks like, and not a flag of its own.
  expect(interfaceFlags("// swift-module-flags: -module-name -o\n")).toEqual([
    "-module-name",
    "-o",
  ]);
});

test("a library's module and system become the names of files, so they are only names", () => {
  const flags = (rest: string): string => `// swift-module-flags: ${rest}\n`;
  expect(moduleOf(flags("-module-name Kit_2"))).toBe("Kit_2");
  expect(() => moduleOf(flags('-module-name "../../Kit"'))).toThrow("not a module's name");
  expect(systemOf(flags("-target arm64-apple-macos14.0"))).toBe("apple-macos14.0");
  expect(() => systemOf(flags("-target arm64-apple-macos14.0/../../x"))).toThrow("not for macOS");
});

test("reads the standard library, with what its flags turn on", async () => {
  const usrs: string[] = [];
  const visit = (d: DeclNode): void => {
    if (d.usr) usrs.push(d.usr);
    d.members?.forEach(visit);
  };
  (await interfaceTree(interfaceOf("Swift"))).items.forEach(visit);
  expect(usrs.length).toBeGreaterThan(8000);
  expect(usrs.some((u) => u.startsWith("s:Sa4span"))).toBe(true);
});

test("an interface can be given the language features of another", () => {
  const line = "// swift-module-flags: -module-name A\npublic func f()\n";
  expect(
    withFeaturesOf(
      line,
      "// swift-module-flags: -enable-experimental-feature Lifetimes -module-name B -enable-upcoming-feature C\n",
    ),
  ).toBe(
    "// swift-module-flags: -enable-experimental-feature Lifetimes -module-name A\npublic func f()\n",
  );
});
