/** What the generated declarations promise, as TypeScript's own compiler reads
 *  them: each type's static and instance members, with those it inherits. */
import { readdirSync } from "node:fs";
import ts from "typescript";

/** What a value can be in JavaScript. `swift` is a Swift value, `objc` an
 *  object with an address, and `{a,b}` a plain object with those keys. */
export type Shape = string;
export type Members = Readonly<Record<string, readonly Shape[]>>;
export interface DeclaredType {
  readonly statics: Members;
  readonly members: Members;
}

const ROOT = new URL("../../", import.meta.url).pathname;
const DIR = `${ROOT}packages/tswift/generated/api`;

/** The modules that have declarations. */
export const declaredModules = (): string[] =>
  readdirSync(DIR)
    .filter((f) => f.endsWith(".ts") && !f.startsWith("_functions") && f !== "_types.ts")
    .map((f) => f.slice(0, -3));

/** By the type's name in the catalog. */
export function declaredTypes(): Map<string, DeclaredType> {
  const { config } = ts.readConfigFile(`${ROOT}tsconfig.json`, (path) => ts.sys.readFile(path)) as {
    config: unknown;
  };
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ROOT);
  const file = (module: string): string => `${DIR}/${module}.ts`;
  const modules = declaredModules();
  const program = ts.createProgram(modules.map(file), { ...options, noEmit: true });
  const checker = program.getTypeChecker();
  const known = new Map<ts.Type, readonly Shape[]>();

  const shapeOf = (type: ts.Type): readonly Shape[] => {
    const { TypeFlags: F } = ts;
    const has = (flags: ts.TypeFlags): boolean => (type.flags & flags) !== 0;
    if (type.isUnion()) return [...new Set(type.types.flatMap(shapes))];
    if (type.isIntersection()) {
      const all = type.types.flatMap(shapes);
      const primitive = all.find((s) => s === "string" || s === "number");
      return primitive === undefined ? [...new Set(all)] : [primitive];
    }
    if (has(F.StringLike)) return ["string"];
    if (has(F.NumberLike)) return ["number"];
    if (has(F.BigIntLike)) return ["bigint"];
    if (has(F.BooleanLike)) return ["boolean"];
    if (has(F.Null)) return ["null"];
    if (has(F.Undefined | F.Void)) return ["undefined"];
    if (!has(F.Object)) return ["any"];
    if (checker.isArrayLikeType(type)) return ["array"];
    if (type.getProperty("_ptr")) return ["objc"];
    if (type.getProperty("_swiftValue")) return ["swift"];
    if (type.getCallSignatures().length > 0 || type.getProperty("metadata")) return ["function"];
    return [
      `{${type
        .getProperties()
        .map((p) => p.name)
        .join(",")}}`,
    ];
  };
  const shapes = (type: ts.Type): readonly Shape[] => {
    let found = known.get(type);
    if (!found) {
      known.set(type, ["any"]); // for a type that mentions itself
      known.set(type, (found = shapeOf(type)));
    }
    return found;
  };

  const out = new Map<string, DeclaredType>();
  for (const module of modules) {
    const source = program.getSourceFile(file(module))!;
    const exports = checker.getSymbolAtLocation(source)!;
    for (const statement of source.statements) {
      if (!ts.isInterfaceDeclaration(statement) || !statement.name.text.endsWith("$Own")) continue;
      const flat = statement.name.text.slice(0, -"$Own".length);
      const members = (name: string): Members => {
        const symbol = checker.tryGetMemberInModuleExports(name, exports);
        return symbol
          ? Object.fromEntries(
              checker
                .getDeclaredTypeOfSymbol(symbol)
                .getProperties()
                .filter((p) => !p.name.startsWith("__@"))
                .map((p) => [p.name, shapes(checker.getTypeOfSymbolAtLocation(p, statement))]),
            )
          : {};
      };
      out.set(`${module}.${flat.replaceAll("$", ".")}`, {
        statics: members(`${flat}$Static`),
        members: { ...members(flat), ...(module === "__C" ? members(`${flat}$Members`) : {}) },
      });
    }
  }
  return out;
}
