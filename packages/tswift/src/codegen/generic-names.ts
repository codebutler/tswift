/** What the interfaces call each generic parameter. The compiler's resolved
 *  tree has only their positions. */
import { genericNames, type DeclNode } from "./compiler-tree";
import type { Declarations } from "./declarations";
import type { ImportedNames } from "./imported-names";
import { UnsupportedType } from "./swift-type";
import type { GenericName } from "./swift-source";

export class GenericNames {
  private constructor(
    private readonly declarations: Declarations,
    private readonly imported: Pick<ImportedNames, "kind" | "swiftName">,
    private readonly names: ReadonlyMap<string, ReadonlyMap<number, readonly GenericName[]>>,
  ) {}

  static async read(
    declarations: Declarations,
    imported: Pick<ImportedNames, "kind" | "swiftName">,
  ): Promise<GenericNames> {
    return new GenericNames(
      declarations,
      imported,
      new Map(
        await Promise.all(
          declarations
            .interfaces()
            .map(async ([module, path, tree]) => [module, await genericNames(path, tree)] as const),
        ),
      ),
    );
  }

  /** Those that `node`, of `module`'s interface, declares itself. One written
   *  `some P` is not among them. */
  own(module: string, node: DeclNode): readonly GenericName[] {
    return (
      this.names
        .get(module)!
        .get(node.range!.start) ?? []
    );
  }

  /** Those of a type and of each it is in, the outermost first. */
  of(context: string): readonly { readonly part: string; readonly own: readonly GenericName[] }[] {
    const parts = context.split(".");
    return (
      parts
        .slice(1)
        .map((part, i) => {
          const found = this.declarations.nominal(
            parts
              .slice(0, i + 2)
              .join("."),
          );
          if (!found)
            return {
              part,
              own: this.imported.kind(context) === "protocol" ? [{ name: "Self" }] : [],
            };
          return {
            part,
            own:
              found.kind === "protocol" ? [{ name: "Self" }] : this.own(found.module, found.node),
          };
        })
    );
  }

  /** What Swift calls a type or protocol, `Module.Outer.Inner`. An imported one
   *  has another name in symbols, and Swift can declare a type in one. */
  swiftName(name: string, isProtocol = false): string {
    if (!name.startsWith("__C.")) return name;
    const parts = name.split(".");
    for (let i = parts.length; i >= 2; i--) {
      const found = this.imported.swiftName(
        parts
          .slice(0, i)
          .join("."),
        isProtocol && i === parts.length,
      );
      if (found !== undefined) return [found, ...parts.slice(i)].join(".");
    }
    throw new UnsupportedType(`${name}, whose name in Swift is not known`);
  }

  /** The same by depth: what declares none has no depth. */
  depths(context: string): readonly (readonly GenericName[])[] {
    return (
      this.of(context)
        .flatMap(({ own }) => (own.length > 0 ? [own] : []))
    );
  }
}

/** What the client library calls a parameter that has no name. */
export const unnamed = (index: number): string => `Some${index}`;
