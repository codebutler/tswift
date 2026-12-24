/**
 * Building the library that `client-library.ts` writes the source of: which way
 * of writing each function the compiler accepts, and the index the function
 * catalog finds them in.
 */
import { compareVersions } from "../runtime/os-version";
import { hiddenNames } from "./hidden-arguments";
import { demangleTrees } from "./symbol-catalog";
import type { TreeNode } from "./swift-type";
import type { ClientSource, Default } from "./client-library";

export interface Diagnostic {
  /** Counted from 1. */
  readonly line: number;
  readonly message: string;
}

export interface Settled {
  readonly text: string;
  /** The way each line is written, or null if it is left out. */
  readonly ways: readonly (number | null)[];
  /** The macOS version a line needs, where the compiler had to say. */
  readonly since: ReadonlyMap<number, string>;
  /** What the compiler said to the first way of each one left out. */
  readonly refused: ReadonlyMap<number, string>;
}

/** What stands for one declaration. */
export type ClientEntry =
  | {
      readonly symbol: string;
      readonly since?: string;
      /** The hidden arguments it takes, as the compiler names them. */
      readonly passed: readonly string[];
      /** For a default: which of the generic parameters of the function it
       *  belongs to it has too, and what the interface says it is. */
      readonly generics?: readonly number[];
      readonly value?: string;
    }
  | { readonly refused: string };

/** By the USR the compiler gives what is declared. */
export interface ClientIndex {
  readonly calls: Readonly<Record<string, ClientEntry>>;
  /** By parameter, counted from 0. */
  readonly defaults: Readonly<Record<string, Readonly<Record<number, ClientEntry>>>>;
  /** Key paths of properties. */
  readonly paths: Readonly<Record<string, ClientEntry>>;
  /** C's types, by their name in symbols. */
  readonly types: Readonly<Record<string, ClientEntry>>;
}

/** The errors a compiler printed about `file`. One about anything else is not
 *  the fault of any one function in it. A compiler that crashed says which
 *  function it was at. */
export function diagnostics(file: string, output: string): Diagnostic[] {
  const [, length, digits] = /^\d+\.\s+While .* function "@\$s\S*?(\d)bs(\d+)/m.exec(output) ?? [];
  if (length !== undefined)
    return [{ line: Number(digits!.slice(0, Number(length) - 2)) + 2, message: "it crashes" }];
  return Array.from(
    output.matchAll(/^(.*?):(\d+):\d+: error: (.*)$/gm),
    ([all, path, line, message]) => {
      if (path !== file) throw new Error(all);
      return { line: Number(line), message: message! };
    },
  );
}

/** Compile until nothing is refused: each function in the next way, and
 *  without it when there is none. The source starts with one line of imports. */
export async function settle(
  source: ClientSource,
  imports: string,
  compile: (text: string) => Promise<readonly Diagnostic[]>,
  from?: Settled,
): Promise<Settled> {
  const ways: (number | null)[] = [...(from?.ways ?? source.lines.map(() => 0))];
  const first = new Map<number, string>(from?.refused);
  const since = new Map<number, string>(from?.since);
  const written = (index: number): string => {
    const way = ways[index];
    if (way === null || way === undefined) return "";
    const { ways: texts, introduced } = source.lines[index]!;
    const version = since.get(index) ?? introduced;
    return `${version === undefined ? "" : `@available(macOS ${version}, *) `}${texts[way]!}`;
  };
  for (;;) {
    const text = [imports, ...source.lines.map((_, i) => written(i)), ""].join("\n");
    const wrong = new Map<number, string>();
    for (const { line, message } of await compile(text)) {
      const index = line - 2;
      if (ways[index] === undefined || ways[index] === null) throw new Error(message);
      if (!wrong.has(index)) wrong.set(index, message);
    }
    if (wrong.size === 0)
      return { text, ways, since, refused: new Map([...first].filter(([i]) => ways[i] === null)) };
    for (const [index, message] of wrong) {
      const [, version] = / is only available in macOS ([\d.]+) or newer$/.exec(message) ?? [];
      if (
        version !== undefined &&
        compareVersions(since.get(index) ?? source.lines[index]!.introduced ?? "0", version) < 0
      ) {
        since.set(index, version);
        continue;
      }
      if (!first.has(index)) first.set(index, message);
      const next = ways[index]! + 1;
      ways[index] = next < source.lines[index]!.ways.length ? next : null;
    }
  }
}

function functionName(tree: TreeNode): string | null {
  let node = tree.children[0]!;
  if (tree.children.length !== 1) return null;
  if (node.kind === "Static") node = node.children[0]!;
  return node.kind === "Function" ? (node.children[1]?.text ?? null) : null;
}

/** The symbol of each `bs<n>` among those a library exports. */
export function clientSymbols(exported: readonly string[]): Map<number, string> {
  const trees = demangleTrees(exported);
  return new Map(
    exported.flatMap((symbol, i): [number, string][] => {
      const [, n] = /^bs(\d+)$/.exec(functionName(trees[i]!) ?? "") ?? [];
      return n === undefined ? [] : [[Number(n), symbol]];
    }),
  );
}

/** `defined`: the LLVM type and arguments of each symbol. */
export function clientIndex(
  source: ClientSource,
  settled: Settled,
  symbols: ReadonlyMap<number, string>,
  defined: ReadonlyMap<string, string>,
): ClientIndex {
  const entry = (index: number, of?: Default): ClientEntry => {
    const way = settled.ways[index];
    if (way === null || way === undefined) return { refused: settled.refused.get(index)! };
    const symbol = symbols.get(index);
    if (symbol === undefined) throw new Error(`no symbol for: ${source.lines[index]!.ways[way]!}`);
    const since = settled.since.get(index);
    const type = defined.get(symbol);
    if (type === undefined) throw new Error(`the compiler does not say what ${symbol} takes`);
    return {
      symbol,
      ...(since === undefined ? {} : { since }),
      passed: hiddenNames(type),
      ...(of === undefined ? {} : { generics: of.generics[way]!, value: of.value }),
    };
  };
  /** One declaration has one entry: another would take its place unnoticed. */
  const put = <K extends string | number>(
    into: Record<K, ClientEntry>,
    key: K,
    made: ClientEntry,
  ): void => {
    if (key in into) throw new Error(`the client library has ${key} twice`);
    into[key] = made;
  };
  const calls: Record<string, ClientEntry> = {};
  const defaults: Record<string, Record<number, ClientEntry>> = {};
  const paths: Record<string, ClientEntry> = {};
  for (const { of, use, parameter, reason } of source.refused) {
    if (use === "default") put((defaults[of] ??= {}), parameter!, { refused: reason });
    else put(use === "call" ? calls : paths, of, { refused: reason });
  }
  source.lines.forEach((l, i) => {
    if (l.calls !== null) put(calls, l.calls, entry(i));
  });
  for (const d of source.defaults) put((defaults[d.of] ??= {}), d.parameter, entry(d.wrapper, d));
  for (const { of, wrapper } of source.paths) put(paths, of, entry(wrapper));
  const types: Record<string, ClientEntry> = {};
  for (const { of, wrapper } of source.types) put(types, of, entry(wrapper));
  return { calls, defaults, paths, types };
}
