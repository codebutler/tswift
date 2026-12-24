/** Choosing, for each function of the client library, a way the compiler takes. */
import { describe, expect, test } from "bun:test";
import { clientIndex, diagnostics, settle } from "tswift/internal/codegen/client-library-build";
import { ClientFunctions } from "tswift/internal/codegen/client-functions";
import type { ClientSource } from "tswift/internal/codegen/client-library";
import type { DeclNode } from "tswift/internal/codegen/compiler-tree";

const SOURCE: ClientSource = {
  imports: ["M"],
  lines: [
    {
      ways: [
        "func bs0<T>() -> T.Type { return T.self }",
        "func bs0() -> (some M::P).Type { return T.self }",
      ],
      calls: null,
    },
    { ways: ["func bs1() { return M::g() }"], calls: "s:g" },
    { ways: ["func bs2() { return M::h() }"], calls: "s:h", introduced: "14.0" },
  ],
  defaults: [{ of: "s:f", parameter: 1, value: "T.self", wrapper: 0, generics: [[1], []] }],
  paths: [{ of: "s:p", wrapper: 1 }],
  types: [
    { of: "__C.CGLayerRef", wrapper: 1 },
    { of: "__C.Gone", wrapper: 2 },
  ],
  refused: [
    { of: "s:x", use: "call", reason: "no" },
    { of: "s:f", use: "default", parameter: 2, reason: "never" },
    { of: "s:q", use: "path", reason: "not" },
  ],
};

describe("settle", () => {
  test("the first way that compiles is used, and what has none is left out", async () => {
    const seen: string[] = [];
    const settled = await settle(SOURCE, "import M", (text) => {
      seen.push(text);
      return Promise.resolve(
        text
          .split("\n")
          .flatMap((l, i) =>
            l.includes("-> T.Type")
              ? [{ line: i + 1, message: "cannot infer T" }]
              : l.includes("M::h(")
                ? [{ line: i + 1, message: "no h" }]
                : [],
          ),
      );
    });
    expect(settled.ways).toEqual([1, 0, null]);
    expect(settled.refused).toEqual(new Map([[2, "no h"]]));
    expect(settled.text).toBe(seen.at(-1)!);
    expect(settled.text.split("\n")).toEqual([
      "import M",
      SOURCE.lines[0]!.ways[1]!,
      SOURCE.lines[1]!.ways[0]!,
      "",
      "",
    ]);
  });

  test("a function is on the systems its declaration says, or the compiler", async () => {
    const seen: string[][] = [];
    const settled = await settle(SOURCE, "", (text) => {
      const lines = text.split("\n");
      seen.push(lines);
      return Promise.resolve(
        lines.flatMap((l, i) =>
          i >= 2 && l !== "" && !l.startsWith("@available(macOS 26.1, *) ")
            ? [{ line: i + 1, message: "'X' is only available in macOS 26.1 or newer" }]
            : [],
        ),
      );
    });
    expect(seen[0]![3]).toBe("@available(macOS 14.0, *) func bs2() { return M::h() }");
    expect(settled.since).toEqual(
      new Map([
        [1, "26.1"],
        [2, "26.1"],
      ]),
    );
    expect(
      settled.text
        .split("\n")
        .slice(2, 4),
    ).toEqual([
      "@available(macOS 26.1, *) func bs1() { return M::g() }",
      "@available(macOS 26.1, *) func bs2() { return M::h() }",
    ]);
  });

  test("an error that is not in a function is one of this library's", async () => {
    await expect(
      settle(SOURCE, "import M", () =>
        Promise.resolve([{ line: 1, message: "no such module 'M'" }]),
      ),
    ).rejects.toThrow("no such module");
  });
});

test("only errors in the file itself are told to it", () => {
  expect(
    diagnostics(
      "BS.swift",
      `BS.swift:4:12: error: no
BS.swift:4:12: note: because
/sdk/M.swiftinterface:9:1: warning: hm
BS.swift:7:1: error: also`,
    ),
  ).toEqual([
    { line: 4, message: "no" },
    { line: 7, message: "also" },
  ]);
  expect(() => diagnostics("BS.swift", "/sdk/M.swiftinterface:9:1: error: hm")).toThrow("hm");
});

test("a function the compiler crashes on is one it refuses", () => {
  expect(
    diagnostics(
      "BS.swift",
      `BS.swift:9:1: warning: hm
error: compile command failed due to signal 11 (use -v to see invocation)
3.\tWhile evaluating request IRGenRequest(IR Generation for file "BS.swift")
4.\tWhile emitting IR SIL function "@$s7SwiftUI12TupleContentV03BS_A6UICoreE5bs394s14PartialKeyPathCyACyxxQp_QPGGyFZ".`,
    ),
  ).toEqual([{ line: 396, message: "it crashes" }]);
});

const DEFINED = new Map([
  ["$zero", "swiftcc ptr (ptr %T)"],
  ["$one", "swiftcc void (ptr %0)"],
  ["$0", "void ()"],
  ["$1", "void ()"],
  ["$2", "void ()"],
]);

test("the index says what stands for each declaration, and why nothing does", () => {
  const settled = {
    text: "",
    ways: [0, 0, null],
    since: new Map([[1, "26.0"]]),
    refused: new Map([[2, "no h"]]),
  };
  expect(
    clientIndex(
      SOURCE,
      settled,
      new Map([
        [0, "$zero"],
        [1, "$one"],
      ]),
      DEFINED,
    ),
  ).toEqual({
    calls: {
      "s:g": { symbol: "$one", passed: [], since: "26.0" },
      "s:h": { refused: "no h" },
      "s:x": { refused: "no" },
    },
    defaults: {
      "s:f": {
        1: { symbol: "$zero", passed: ["T"], generics: [1], value: "T.self" },
        2: { refused: "never" },
      },
    },
    paths: { "s:p": { symbol: "$one", passed: [], since: "26.0" }, "s:q": { refused: "not" } },
    types: {
      "__C.CGLayerRef": { symbol: "$one", passed: [], since: "26.0" },
      "__C.Gone": { refused: "no h" },
    },
  });
  // The second way to write a default does not have what the first does.
  const other = clientIndex(
    SOURCE,
    { ...settled, ways: [1, 0, null] },
    new Map([
      [0, "$zero"],
      [1, "$one"],
    ]),
    DEFINED,
  );
  expect(other.defaults["s:f"]![1]).toEqual({
    symbol: "$zero",
    passed: ["T"],
    generics: [],
    value: "T.self",
  });
});

test("a declaration has one entry", () => {
  const twice = { ...SOURCE, paths: [...SOURCE.paths, { of: "s:p", wrapper: 1 }] };
  expect(() =>
    clientIndex(
      twice,
      { text: "", ways: [0, 0, 0], since: new Map(), refused: new Map() },
      new Map([
        [0, "$0"],
        [1, "$1"],
        [2, "$2"],
      ]),
      DEFINED,
    ),
  ).toThrow("s:p twice");
});

test("a default that this SDK writes differently is one the library lacks", () => {
  const source = Buffer.from("func f(a: Int = max(1, 2))");
  const start = source.indexOf("max");
  const node: DeclNode = {
    _kind: "func_decl",
    usr: "s:f",
    params: {
      params: [{ expression: { _kind: "call_expr", range: { start, end: source.indexOf(")") } } }],
    },
  };
  const symbol = "$s13BS_Foundation3bs1SiyF";
  const having = (value: string): ClientFunctions =>
    new ClientFunctions([
      {
        name: "M",
        tree: { source },
        index: {
          calls: {},
          paths: {},
          types: {},
          defaults: { "s:f": { 0: { symbol, passed: [], generics: [], value } } },
        },
      },
    ]);
  expect(having("max(1, 2)").default("M", node, 0).function.symbol).toBe(symbol);
  expect(() => having("max(1, 3)").default("M", node, 0)).toThrow("another default");
  expect(() => having("max(1, 2)").default("M", node, 1)).toThrow("does not have this default");
});
