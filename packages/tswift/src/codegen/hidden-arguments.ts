/**
 * What a generic function is passed besides its arguments: the metadata of its
 * type parameters, then a witness table for each conformance, without those it
 * can read from an argument (`PolymorphicConvention`, lib/IRGen/GenProto.cpp).
 *
 * Which those are is not worked out here. The compiler gives each such argument
 * of a function it emits a name, the type's as printed or `type.Protocol`
 * (`setTypeMetadataName` and `setProtocolWitnessTableName`, the same file).
 */
import { UnsupportedType, type Requirement, type SwiftType } from "./swift-type";

export type HiddenArgument =
  /** The metadata of the value or class the function is called on. */
  | readonly ["self"]
  | readonly ["type", depth: number, index: number]
  /** The witness table of one of the function's requirements. */
  | readonly ["table", requirement: number];

export interface GenericFunction {
  /** The type it belongs to, without its module: `Section`, `Chart.Body`. */
  readonly context: string;
  /** Generic parameters at each depth. */
  readonly generics: readonly number[];
  /** Their names; null for one written `some P`. */
  readonly names: readonly (readonly (string | null)[])[];
  readonly requirements: readonly Requirement[];
}

/** The type and arguments of each Swift function that LLVM code defines, by
 *  symbol: `swiftcc void (ptr %0, ptr %T, ptr %T.Hashable)`. */
export function definedFunctions(llvm: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of llvm.split("\n")) {
    if (!line.startsWith("define ")) continue;
    const name = line.indexOf("@");
    const from = line.indexOf("(", name);
    const symbol = line
      .slice(name + 1, from)
      .replaceAll('"', "");
    if (!symbol.startsWith("$s")) continue;
    let depth = 0;
    let to = from;
    do {
      if (line[to] === "(") depth++;
      else if (line[to] === ")") depth--;
      to++;
    } while (depth > 0);
    found.set(symbol, `${line.slice("define ".length, name)}${line.slice(from, to)}`);
  }
  return found;
}

/** The names of the hidden arguments in a function's LLVM type and arguments,
 *  `swiftcc void (ptr %0, ptr %T, ptr %T.Sequence)`. Its own have numbers. */
export function hiddenNames(ir: string): string[] {
  const names: string[] = [];
  let depth = 0;
  /** The last name in the argument being read: its type can come before. */
  let last: string | null = null;
  const ended = (): void => {
    if (last !== null && !Number.isInteger(Number(last))) names.push(unescaped(last));
    last = null;
  };
  for (let at = 0; at < ir.length; at++) {
    const c = ir[at]!;
    if (c === "%") {
      const isQuoted = ir[at + 1] === '"';
      const from = at + (isQuoted ? 2 : 1);
      let to = from;
      while (to < ir.length && !(isQuoted ? '"' : ",) ").includes(ir[to]!)) to++;
      last = depth === 1 && ir[to + (isQuoted ? 1 : 0)] !== " " ? ir.slice(from, to) : null;
      at = isQuoted ? to : to - 1;
    } else if ("([{<".includes(c)) depth++;
    else if (")]}>".includes(c)) {
      if (depth === 1) ended();
      depth--;
    } else if (c === "," && depth === 1) ended();
  }
  return names;
}

/** The size of each kind of LLVM value that is passed in one register. */
const REGISTERS: Readonly<Record<string, PassedValue>> = {
  ptr: 8,
  i64: 8,
  i32: 4,
  i16: 2,
  i8: 1,
  i1: 1,
  double: "double",
  float: "float",
};

/** One register's worth of an argument: how many bytes of a whole number or a
 *  pointer, or what kind of float. */
export type PassedValue = 1 | 2 | 4 | 8 | "double" | "float";

/** What a function is passed before its hidden arguments, in the same LLVM
 *  type: results it writes, then its own arguments. What has a register for
 *  itself is not among them. */
export function passedBefore(ir: string): PassedValue[] {
  const out: PassedValue[] = [];
  const list = ir.slice(ir.indexOf("(") + 1, ir.lastIndexOf(")"));
  let depth = 0;
  let from = 0;
  for (let at = 0; at <= list.length; at++) {
    const c = list[at];
    if (c !== undefined && "([{<".includes(c)) depth++;
    else if (c !== undefined && ")]}>".includes(c)) depth--;
    if (c !== undefined && (c !== "," || depth > 0)) continue;
    const argument = list
      .slice(from, at)
      .trim();
    from = at + 1;
    if (argument === "") continue;
    if (hiddenNames(`(${argument})`).length > 0) return out;
    const words = argument.split(" ");
    if (
      words.some(
        (w) =>
          w === "swiftself" || w === "swifterror" || w === "swiftasync" || w.startsWith("sret("),
      )
    )
      continue;
    const passed = REGISTERS[words[0]!];
    if (passed === undefined)
      throw new UnsupportedType(`an argument that is passed as ${words[0]}`);
    out.push(passed);
  }
  return out;
}

/** LLVM writes a byte that is not printable as `\` and two digits. */
function unescaped(name: string): string {
  if (!name.includes("\\")) return name;
  const bytes: number[] = [];
  for (let i = 0; i < name.length; i++) {
    if (name[i] === "\\") bytes.push(Number.parseInt(name.slice(i + 1, (i += 2) + 1), 16));
    else bytes.push(name.charCodeAt(i));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** What a protocol's requirement is passed: everything its own signature has,
 *  as nothing is read from an argument (the constructor of
 *  `PolymorphicConvention`), and then `Self` and its table
 *  (`expandTrailingWitnessSignature`). The compiler does not name these. */
export function witnessArguments(
  fn: Pick<GenericFunction, "generics" | "requirements">,
  hasTable: (protocol: string) => boolean,
): HiddenArgument[] {
  const isSelf = (t: SwiftType): boolean => t.k === "param" && t.depth === 0;
  const fixed = fn.requirements
    .flatMap((r) => (r.k === "same" ? [r.type, r.to] : []))
    .find((t) => t.k === "param");
  if (fixed) throw new UnsupportedType("a requirement whose own type is another");
  const own = fn.generics
    .slice(1)
    .flatMap((count, i) =>
      Array.from({ length: count }, (_, index) => ["type", i + 1, index] as const),
    );
  const tables = fn.requirements.flatMap((r, i) =>
    r.k === "conforms" && hasTable(r.protocol) ? [{ r, table: ["table", i] as const }] : [],
  );
  const [first, ...others] = tables.filter((t) => isSelf(t.r.type));
  if (!first || others.length > 0)
    throw new UnsupportedType("a requirement of more than one protocol");
  return [
    ...own,
    ...tables
      .filter((t) => t !== first)
      .map((t) => t.table),
    ["type", 0, 0],
    first.table,
  ];
}

/** Whether `rest` is nothing, or the number LLVM adds to a name in use. */
const isNumber = (rest: string): boolean =>
  Array.from(rest)
    .every((c) => c >= "0" && c <= "9");

/** `Outer<T>.Inner` as `Outer.Inner`. */
function withoutArguments(type: string): string {
  let depth = 0;
  let out = "";
  for (const c of type) {
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (depth === 0) out += c;
  }
  return out;
}

export function hiddenArguments(fn: GenericFunction, passed: readonly string[]): HiddenArgument[] {
  /** What follows the name of `type` at the start of `name`, for each way to read it. */
  const after = (type: SwiftType, name: string): string[] => {
    if (type.k === "member") {
      const own = `.${type.name}`;
      return after(type.base, name).flatMap((rest) =>
        rest.startsWith(own) ? [rest.slice(own.length)] : [],
      );
    }
    if (type.k !== "param") return [];
    const declared = fn.names[type.depth]?.[type.index];
    const spellings = [`τ_${type.depth}_${type.index}`, ...(declared ? [declared] : [])];
    const rests = spellings.flatMap((s) => (name.startsWith(s) ? [name.slice(s.length)] : []));
    if (declared !== null || !name.startsWith("some ")) return rests;
    // `some P`, `some P & Q`, `some P.P`: any part of it can be the type.
    return [
      ...rests,
      ...Array.from(name, (c, i) => (c === "." ? name.slice(i) : null))
        .filter((r) => r !== null),
      "",
    ];
  };
  const all: { argument: HiddenArgument; is: (name: string) => boolean }[] = [
    ...fn.generics.flatMap((count, depth) =>
      Array.from({ length: count }, (_, index) => ({
        argument: ["type", depth, index] as const,
        is: (name: string) =>
          after({ k: "param", depth, index }, name).some((rest) => isNumber(rest)) &&
          !isTable(name),
      })),
    ),
    ...fn.requirements.flatMap((r, i) =>
      r.k !== "conforms"
        ? []
        : [
            {
              argument: ["table", i] as const,
              is: (name: string) => {
                const protocol = `.${r.protocol.slice(r.protocol.lastIndexOf(".") + 1)}`;
                return after(r.type, name).some(
                  (rest) => rest.startsWith(protocol) && isNumber(rest.slice(protocol.length)),
                );
              },
            },
          ],
    ),
  ];
  const tables = all.filter((a) => a.argument[0] === "table");
  function isTable(name: string): boolean {
    return tables.some((t) => t.is(name));
  }

  // Its own type, with parameters: `Chart<Content>`.
  const isSelf = passed[0]?.includes("<") === true && withoutArguments(passed[0]) === fn.context;
  const names = isSelf ? passed.slice(1) : passed;
  /** Every way to read `names` from `at` on, in order. */
  const readings = (at: number, from: number): HiddenArgument[][] => {
    if (at === names.length) return [[]];
    return (
      all
        .slice(from)
        .flatMap((a, i) =>
          a.is(names[at]!)
            ? readings(at + 1, from + i + 1).map((rest) => [a.argument, ...rest])
            : [],
        )
    );
  };
  let found = readings(0, 0);
  if (found.length === 0) {
    // A protocol that another was made to refine later is out of order.
    const each = names.map((name) => all.filter((a) => a.is(name)));
    if (each.every((a) => a.length === 1) && new Set(each.flat()).size === names.length)
      found = [
        each
          .flat()
          .map((a) => a.argument),
      ];
  }
  if (found.length !== 1)
    throw new UnsupportedType(
      `${found.length === 0 ? "no way" : "more than one way"} to read the hidden arguments ${passed.join(", ")}`,
    );
  return isSelf ? [["self"], ...found[0]!] : found[0]!;
}
