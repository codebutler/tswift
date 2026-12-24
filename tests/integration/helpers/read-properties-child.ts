/**
 * Read every property that takes no argument, of each type and of each value
 * that gives, and compare what comes back with what its type says.
 *
 *   bun read-properties-child.ts <shapes.json> <log> <report.json>
 *
 * Some of Apple's stop the program, by design. The log has what is about to be
 * read, so that the last line of one that stopped is where; started again with
 * the same log, it leaves that one out.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { functionCatalog as catalog } from "tswift/_functions";
import { extensions, swift, typeObject } from "tswift/internal/swiftui/swift";
import { isSwiftValueHolder, toSwiftValue, type SwiftValueHolder } from "tswift/internal/value";
import { declaredModules, type DeclaredType, type Shape } from "../../helpers/declared-types";

const [shapesPath, log, report] = process.argv.slice(2) as [string, string, string];
const declared = new Map(JSON.parse(readFileSync(shapesPath, "utf8")) as [string, DeclaredType][]);
await Promise.all(declaredModules().map((m) => import(`tswift/${m}`)));

const DONE = "done ";
const before = existsSync(log)
  ? readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l !== "")
  : [];
const finished = new Set(
  before
    .filter((l) => l.startsWith(DONE))
    .map((l) => l.slice(DONE.length)),
);
const stopped = new Set(before.filter((l) => !l.startsWith(DONE) && !finished.has(l)));

/** How far to follow what a property gives. */
const DEPTH = 3;
const wrong: string[] = [];
const values: {
  readonly context: string;
  readonly value: SwiftValueHolder;
  readonly depth: number;
}[] = [];
const seen = new Set<string>();
let fine = 0;

/** The name of a type without what it is of: `Swift.Array` for an `Array<Int>`. */
function contextOf(metadata: bigint): string {
  const { module, name } = swift.types.qualifiedName(metadata);
  let inside = 0;
  return `${module}.${Array.from(name)
    .filter((c) => {
      if (c === "<") inside++;
      const isOutside = inside === 0;
      if (c === ">") inside--;
      return isOutside;
    })
    .join("")}`;
}

function shapeOf(value: unknown): Shape {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (isSwiftValueHolder(value))
    return typeof Reflect.get(value, "_ptr") === "bigint" ? "objc" : "swift";
  return typeof value === "object" ? `{${Object.keys(value).join(",")}}` : typeof value;
}

/** Whether a value is one of what its type says. One that can also be called,
 *  such as `Dictionary.indices`, is a function too. */
function fits(is: Shape, value: unknown, said: readonly Shape[]): boolean {
  if (typeof value === "function" && said.includes("function")) return true;
  if (said.includes("any") || said.includes(is) || (is === "objc" && said.includes("swift")))
    return true;
  const keys = (s: Shape): string[] =>
    s
      .slice(1, -1)
      .split(",");
  return (
    is.startsWith("{") &&
    said.some((s) => s.startsWith("{") && keys(s).every((k) => keys(is).includes(k)))
  );
}

function check(where: string, said: readonly Shape[], read: () => unknown, depth: number): void {
  if (seen.has(where) || stopped.has(where)) return;
  seen.add(where);
  appendFileSync(log, `${where}\n`);
  try {
    const value = read();
    const is = shapeOf(value);
    if (fits(is, value, said)) fine++;
    else wrong.push(`${where} is ${is}, not ${said.join(" | ")}`);
    if (depth < DEPTH && isSwiftValueHolder(value)) {
      const context = contextOf(toSwiftValue(value).metadata);
      if (declared.has(context)) values.push({ context, value, depth: depth + 1 });
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    // Swift refuses these too, when it compiles, and the error says what to do.
    if (
      !/needs macOS \d|is not on macOS \d|is generic: say what it is of|^\.\w+: needs .+ to (be|conform to) /.test(
        why,
      )
    )
      wrong.push(`${where} throws ${why.split("\n")[0]}`);
  }
  appendFileSync(log, `${DONE}${where}\n`);
}

/** Not an async one, which waits, for the App Store as a rule. */
const isProperty = (
  functions: readonly { readonly kind: string; readonly async?: boolean }[],
): boolean => functions.some((f) => f.kind === "getter" && !f.async);

for (const [context, { statics }] of declared) {
  if ((catalog.descriptors[context]?.kind ?? catalog.imported[context]) === "protocol") continue;
  const type: object = typeObject(context);
  for (const [name, said] of Object.entries(statics)) {
    if (name === "metadata" || name === "prototype" || swift.isContext(`${context}.${name}`))
      continue;
    const own = swift.statics(context, name);
    if (said.includes("function") || (own.length > 0 && !isProperty(own))) continue;
    check(`${context}.${name}`, said, () => Reflect.get(type, name) as unknown, 0);
  }
}
for (const { context, value, depth } of values) {
  for (const [name, said] of Object.entries(declared.get(context)!.members)) {
    if (extensions.has(name) || !isProperty(swift.members(toSwiftValue(value), name))) continue;
    check(`${context}#${name}`, said, () => Reflect.get(value, name) as unknown, depth);
  }
}
writeFileSync(report, JSON.stringify({ wrong, stopped: [...stopped], fine }));
process.exit(0);
