/**
 * Which parameters of Swift's generic types TypeScript's types have too.
 *
 * Every view is generic over what is in it, and naming all of that would make
 * types nobody can read or check quickly. A parameter is kept where a closure
 * can be given a value that depends on it: `Array`'s element, which `forEach`
 * gives one, but not `VStack`'s content.
 */
import type { CatalogFunction } from "./function-catalog";
import type { SwiftType } from "./swift-type";

export interface TypeParameters {
  /** How many a type has at each depth: those of the types it is in first. */
  readonly depths: readonly number[];
  /** Which of all of them are kept, counted from the outermost. */
  readonly kept: readonly number[];
}

/** What a module's types have, for the libraries that are added to it. */
export interface KeptTypes {
  readonly parameters: Readonly<Record<string, TypeParameters>>;
  /** The associated types that a closure is given, `Swift.Sequence.Element`. */
  readonly associated: readonly string[];
}

/** What each type conforms to and inherits from, by its name. */
export type Conformances = Readonly<Record<string, readonly string[]>>;

export interface GenericType {
  readonly depths: readonly number[];
  /** What each associated type is, by `Protocol.Name`, in its own parameters. */
  readonly associated: ReadonlyMap<string, SwiftType>;
}

/** Counted from the outermost, or null if it is a function's own. */
export function flatIndex(
  type: SwiftType & { k: "param" },
  depths: readonly number[],
): number | null {
  return type.depth < depths.length
    ? depths
        .slice(0, type.depth)
        .reduce((a, b) => a + b, 0) + type.index
    : null;
}

/** What a function's closures are given. */
function* received(fn: CatalogFunction): Generator<SwiftType> {
  const within = function* (type: SwiftType): Generator<SwiftType> {
    if (type.k === "function") {
      yield* type.params;
      yield* within(type.result);
    } else if (type.k === "nominal") for (const a of type.args ?? []) yield* within(a);
  };
  for (const p of fn.params) yield* within(p.type);
}

export const associatedKey = ({ protocol, name }: SwiftType & { k: "member" }): string | null =>
  protocol ? `${protocol}.${name}` : null;

export function keptParameters(
  functions: Readonly<Record<string, Readonly<Record<string, readonly CatalogFunction[]>>>>,
  types: ReadonlyMap<string, GenericType>,
  base: KeptTypes = { parameters: {}, associated: [] },
): KeptTypes {
  const kept = new Map<string, Set<number>>([...types].map(([name]) => [name, new Set<number>()]));
  for (const [name, { kept: of }] of Object.entries(base.parameters))
    if (!types.has(name)) kept.set(name, new Set(of));
  const associated = new Set(base.associated);
  let changed = true;
  const show = (type: SwiftType, name: string): void => {
    switch (type.k) {
      case "param": {
        const own = types.get(name);
        const index = own ? flatIndex(type, own.depths) : null;
        if (
          index === null ||
          kept
            .get(name)!
            .has(index)
        )
          return;
        kept
          .get(name)!
          .add(index);
        changed = true;
        return;
      }
      case "member": {
        const key = associatedKey(type);
        if (key !== null && !associated.has(key)) {
          associated.add(key);
          changed = true;
        }
        show(type.base, name);
        return;
      }
      case "nominal":
        (type.args ?? []).forEach((a, i) => {
          if (
            type.name === "Swift.Optional" ||
            kept
              .get(type.name)
              ?.has(i)
          )
            show(a, name);
        });
        return;
      case "tuple":
        for (const e of type.elements) show(e, name);
        return;
      case "metatype":
      case "inout":
        show(type.of, name);
        return;
      default:
    }
  };
  while (changed) {
    changed = false;
    for (const [context, members] of Object.entries(functions)) {
      for (const all of Object.values(members))
        for (const fn of all)
          if (!fn.internal) for (const type of received(fn)) show(type, context);
    }
    for (const [name, type] of types)
      for (const [key, is] of type.associated) if (associated.has(key)) show(is, name);
  }
  return {
    parameters: Object.fromEntries(
      [...types]
        .filter(([, t]) => t.depths.some((n) => n > 0))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, { depths }]) => [
          name,
          { depths, kept: [...kept.get(name)!].sort((a, b) => a - b) },
        ]),
    ),
    associated: [...associated].sort(),
  };
}
