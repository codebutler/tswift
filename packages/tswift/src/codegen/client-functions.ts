/**
 * What stands in `trampoline/client/` for the functions and default arguments
 * an interface gives only as source.
 *
 * `scripts/build-client-library.ts` compiled them, once, for the package. What
 * an interface here declares is found by the USR the compiler gives it, which
 * has its name and all its types. A default is not in that, so one that a
 * different SDK writes differently is one the library lacks.
 */
import { existsSync, readFileSync } from "node:fs";
import { interfaceTree, type DeclNode, type SourceTree } from "./compiler-tree";
import type { ClientEntry, ClientIndex } from "./client-library-build";
import { expressionText, SELF_PATH } from "./client-library";
import type { EmittedType } from "./function-catalog";
import { demangleTrees, functionFromTree, type FunctionSymbol } from "./symbol-catalog";
import { UnsupportedType } from "./swift-type";

export interface ClientDefault {
  readonly function: FunctionSymbol;
  /** Which of the generic parameters of the function whose default it gives it
   *  has too. */
  readonly generics: readonly number[];
}

interface Module {
  readonly index: ClientIndex;
  readonly source: Buffer;
}

type Compiled = Extract<ClientEntry, { symbol: string }>;

export class ClientFunctions {
  private readonly modules = new Map<string, Module>();
  private readonly functions = new Map<string, FunctionSymbol | string>();
  private readonly taken = new Map<string, readonly string[]>();

  /** `modules`: each one's interface and index. */
  constructor(
    modules: Iterable<{
      readonly name: string;
      readonly tree: Pick<SourceTree, "source">;
      readonly index: ClientIndex;
    }>,
  ) {
    const symbols: string[] = [];
    const collect = (e: ClientEntry): void => {
      if (!("symbol" in e)) return;
      if ((e as Partial<Compiled>).passed === undefined)
        throw new Error("the client library is older than this: run `make` in src/trampoline");
      symbols.push(e.symbol);
      this.taken.set(e.symbol, e.passed);
    };
    for (const { name, tree, index } of modules) {
      if ((index as Partial<ClientIndex>).types === undefined)
        throw new Error("the client library is older than this: run `make` in src/trampoline");
      this.modules.set(name, { index, source: tree.source });
      Object.values(index.calls)
        .forEach(collect);
      Object.values(index.paths)
        .forEach(collect);
      Object.values(index.defaults)
        .flatMap((d) => Object.values(d))
        .forEach(collect);
    }
    demangleTrees(symbols).forEach((tree, i) => {
      const symbol = symbols[i]!;
      try {
        this.functions.set(symbol, functionFromTree(symbol, tree)!);
      } catch (e) {
        if (!(e instanceof UnsupportedType)) throw e;
        this.functions.set(symbol, e.message);
      }
    });
  }

  /** Those there are for `modules`: `indexOf` says where each one's index is. */
  static async shipped(
    modules: readonly string[],
    interfaceOf: (module: string) => string,
    indexOf: (module: string) => string,
  ): Promise<ClientFunctions> {
    const found = modules.filter((name) => existsSync(indexOf(name)));
    return new ClientFunctions(
      await Promise.all(
        found.map(async (name) => ({
          name,
          tree: await interfaceTree(interfaceOf(name)),
          index: JSON.parse(readFileSync(indexOf(name), "utf8")) as ClientIndex,
        })),
      ),
    );
  }

  /** The hidden arguments one of the library's functions takes, as the compiler
   *  names them. */
  passed(symbol: string): readonly string[] | undefined {
    return this.taken.get(symbol);
  }

  private function(entry: ClientEntry | undefined, absent: string): FunctionSymbol {
    if (!entry) throw new UnsupportedType(absent);
    if ("refused" in entry) throw new UnsupportedType(`the compiler: ${entry.refused}`);
    const fn = this.functions.get(entry.symbol)!;
    if (typeof fn === "string") throw new UnsupportedType(fn);
    return entry.since === undefined ? fn : { ...fn, introduced: entry.since };
  }

  /** What calls the function that `node` of `module`'s interface declares. */
  call(module: string, node: DeclNode): FunctionSymbol {
    return this.function(
      this.modules.get(module)?.index.calls[node.usr!],
      "compiled into its callers, and not in the client library",
    );
  }

  /** The symbol of what calls the declaration with this USR, whichever module's. */
  symbolOf(usr: string): string | undefined {
    for (const { index } of this.modules.values()) {
      const entry = index.calls[usr];
      if (entry && "symbol" in entry) return entry.symbol;
    }
    return undefined;
  }

  /** What gives the key path of the property it declares, `\Root.name`. */
  path(module: string, node: DeclNode): FunctionSymbol {
    return this.function(
      this.modules.get(module)?.index.paths[node.usr!],
      "the client library has no key path of it",
    );
  }

  /** What gives a type of C's: the first library that has it. */
  type(name: string): EmittedType | undefined {
    for (const [client, { index }] of this.modules) {
      const entry = index.types[name];
      if (entry && "symbol" in entry)
        return {
          client,
          symbol: entry.symbol,
          ...(entry.since === undefined ? {} : { introduced: entry.since }),
        };
    }
    return undefined;
  }

  /** What gives a type's `\.self`. */
  self(): FunctionSymbol | null {
    const entry = this.modules.get("Swift")?.index.paths[SELF_PATH];
    const fn = entry && "symbol" in entry ? this.functions.get(entry.symbol) : undefined;
    return typeof fn === "object" ? fn : null;
  }

  /** What gives a default argument of the function it declares. */
  default(module: string, node: DeclNode, parameter: number): ClientDefault {
    const found = this.modules.get(module);
    const entry = found?.index.defaults[node.usr!]?.[parameter];
    const fn = this.function(entry, "the client library does not have this default");
    const { value, generics } = entry as Compiled;
    if (value !== expressionText(found!.source, node.params!.params![parameter]!.expression!))
      throw new UnsupportedType("this SDK has another default than the client library");
    return { function: fn, generics: generics! };
  }
}
