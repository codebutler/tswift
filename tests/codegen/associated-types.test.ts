/** What the generator takes from an interface as a type's associated types is
 *  what Swift's runtime says they are. A closure's types are written from it. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { functionCatalog } from "tswift/_functions";
import type { Requirement, SwiftType } from "tswift/internal/codegen/swift-type";
import { Generics } from "tswift/internal/runtime/swift-types";
import { swift } from "tswift/internal/swiftui/swift";

interface Described {
  readonly depths: readonly number[];
  readonly associated: Readonly<Record<string, SwiftType>>;
}

const nominal = (name: string, ...args: SwiftType[]): SwiftType =>
  args.length > 0 ? { k: "nominal", name, args } : { k: "nominal", name };
const int = nominal("Swift.Int");
/** Types to put for a generic type's parameters, whichever fit. */
const candidates = [
  int,
  nominal("Swift.String"),
  nominal("Swift.Double"),
  nominal("Swift.Array", int),
  nominal("Swift.UInt8"),
  nominal("SwiftUI.Text"),
  nominal("SwiftUI.DragGesture"),
  nominal("Combine.Just", int),
  nominal("Swift.AsyncStream", int),
  nominal("Swift.LazySequence", nominal("Swift.Array", int)),
  nominal("Swift.Float"),
];

function put(type: SwiftType, args: readonly SwiftType[], depths: readonly number[]): SwiftType {
  const inside = (t: SwiftType): SwiftType => put(t, args, depths);
  switch (type.k) {
    case "param":
      return args[
        depths
          .slice(0, type.depth)
          .reduce((a, b) => a + b, 0) + type.index
      ]!;
    case "member":
      return { ...type, base: inside(type.base) };
    case "nominal":
      return type.args ? { ...type, args: type.args.map(inside) } : type;
    case "tuple":
      return { ...type, elements: type.elements.map(inside) };
    case "metatype":
    case "inout":
      return { ...type, of: inside(type.of) };
    default:
      return type;
  }
}

/** Every way to put one candidate for all, or one for each of two. */
function* choices(count: number): Generator<SwiftType[]> {
  for (const c of candidates) yield Array.from({ length: count }, () => c);
  if (count === 2)
    for (const a of candidates) for (const b of candidates) if (a !== b) yield [a, b];
}

const described = JSON.parse(
  readFileSync(
    new URL("../../packages/tswift/generated/api/_associated.json", import.meta.url),
    "utf8",
  ),
) as Readonly<Record<string, Described>>;

/** The metadata, or null if the runtime has none for it or it does not fit. */
function metadata(type: SwiftType): bigint | null {
  try {
    return swift.types.metadata(type, new Generics([]));
  } catch {
    return null;
  }
}

/** What a generic type requires of its parameters: what all of its functions do.
 *  Null if nobody can tell, as it has none, or if a parameter has to be of a
 *  class or an Objective-C protocol, which none of the candidates is. */
function required(name: string): Requirement[] | null {
  const all = Object.values(functionCatalog.functions[name] ?? {})
    .flat()
    .map((f) => f.requirements);
  if (
    all
      .flat()
      .some((r) => r.k === "superclass" || (r.k === "conforms" && r.protocol.startsWith("__C.")))
  )
    return null;
  const [first, ...others] = all.map((rs) => rs.map((r) => [JSON.stringify(r), r] as const));
  return (
    first
      ?.filter(([key]) => others.every((o) => o.some(([k]) => k === key)))
      .map(([, r]) => r) ?? null
  );
}

/** Swift's runtime does not check these, and ends the process later. */
function fits(
  requirements: readonly Requirement[],
  args: readonly SwiftType[],
  depths: readonly number[],
): boolean {
  return requirements.every((r) => {
    const type = metadata(put(r.type, args, depths));
    if (type === null) return false;
    if (r.k === "conforms") return swift.types.witness(type, r.protocol) !== 0n;
    return r.k === "same" && type === metadata(put(r.to, args, depths));
  });
}

test("the associated types of Apple's types are those of the runtime", () => {
  const different: string[] = [];
  const count = { same: 0, sameGeneric: 0, tuples: 0, notAsked: 0 };
  for (const [name, { depths, associated }] of Object.entries(described)) {
    const parameters = depths.reduce((a, b) => a + b, 0);
    const requirements = parameters === 0 ? [] : required(name);
    for (const [key, written] of Object.entries(associated)) {
      const at = key.lastIndexOf(".");
      let asked = false;
      for (const args of parameters === 0 ? [[]] : choices(parameters)) {
        const base = nominal(name, ...args);
        if (requirements === null || !fits(requirements, args, depths)) continue;
        if (metadata(base) === null) continue;
        const is = metadata({
          k: "member",
          base,
          protocol: key.slice(0, at),
          name: key.slice(at + 1),
        });
        const says = metadata(put(written, args, depths));
        if (is === null || says === null) continue;
        asked = true;
        // A tuple's labels are part of its type and are not kept.
        if (is === says) count[parameters === 0 ? "same" : "sameGeneric"]++;
        else if (written.k === "tuple") count.tuples++;
        else different.push(`${name} ${key}`);
        break;
      }
      if (!asked) count.notAsked++;
    }
  }
  expect(different).toEqual([]);
  if (process.env.ASSOCIATED_COUNTS) console.log(count);
  expect(count.same).toBeGreaterThan(200);
  expect(count.sameGeneric).toBeGreaterThan(100);
});
