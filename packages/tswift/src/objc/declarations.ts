/**
 * What the SDK's Objective-C headers declare: which selectors are API, of what
 * class an object is and whether it can be nil, what a block is given, and
 * which methods are a property's. The runtime knows none of it. It lists every
 * method of every loaded category, and says of an object only that it is one.
 *
 * Clang reads the headers, through `declarations.c`. This runs when code is
 * generated and needs the developer tools; what programs need of it is
 * generated (`generated/objc/_blocks.ts`).
 */
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { developerTool } from "../codegen/developer-tools";
import { getActiveSDKPath, sdkVersion } from "../codegen/sdk";
import { RESULT } from "./encoding";

/** Whether something can be nil. A header need not say. */
interface Nullable {
  readonly nullable?: boolean;
}

/** An object of a class, or `id`, or `instancetype`: the receiver's class. */
export interface ObjectType extends Nullable {
  readonly object: string;
  /** What is in it, of a class that is generic. */
  readonly args?: readonly HeaderType[];
  readonly protocols?: readonly string[];
}

/** An object of a class that a generic class is given, `ObjectType` in `NSArray`. */
export interface ParameterType extends Nullable {
  readonly parameter: string;
}

/** The type of a block's result, then those of what it is given. */
export interface BlockType extends Nullable {
  readonly block: readonly HeaderType[];
}

/** A type in a header. What is neither an object nor a block is written as
 *  Objective-C encodes it. */
export type HeaderType = string | ObjectType | ParameterType | BlockType;

export const isBlock = (type: HeaderType): type is BlockType =>
  typeof type !== "string" && "block" in type;

export interface Declaration {
  /** The class or protocol. A category's methods are its class's. */
  readonly owner: string;
  /** After `+` or `-`. */
  readonly selector: string;
  /** Of the result, then of each parameter. */
  readonly types: readonly HeaderType[];
  /** A conforming class need not have it. */
  readonly optional: boolean;
  /** Of a protocol's method, what the runtime would say of its types. */
  readonly encoding?: string;
  /** Whose header it is in, or null for the runtime's own. */
  readonly framework: string | null;
}

export interface Property {
  readonly owner: string;
  /** The method that reads it, after `+` or `-`. Its type is the property's. */
  readonly getter: string;
  /** The selector of the method that sets it, or null. */
  readonly setter: string | null;
}

export interface ClassDeclaration {
  readonly superclass: string | null;
  /** What the superclass is generic over, here: classes and own parameters. */
  readonly inherits: readonly string[];
  /** What it is generic over. */
  readonly parameters: readonly string[];
  readonly protocols: readonly string[];
  /** Those of its protocols that only a category of another framework says it
   *  conforms to, with the framework. */
  readonly adopted?: Readonly<Record<string, string | null>>;
  readonly framework: string | null;
}

export interface ProtocolDeclaration {
  readonly protocols: readonly string[];
  readonly framework: string | null;
}

export interface Declarations {
  readonly classes: ReadonlyMap<string, ClassDeclaration>;
  readonly protocols: ReadonlyMap<string, ProtocolDeclaration>;
  readonly methods: readonly Declaration[];
  readonly properties: readonly Property[];
  /** By framework, the classes and protocols that it has from another: a header
   *  that only includes one of theirs, as `CoreLocation/CLLocation.h` does. */
  readonly passedOn: ReadonlyMap<string, readonly string[]>;
}

/** How Objective-C encodes a type, a block with its signature: `@?<v@?@Q>`. */
export function encodingOf(type: HeaderType): string {
  if (typeof type === "string") return type;
  if (!("block" in type)) return "@";
  const [result, ...parameters] = type.block.map(encodingOf);
  return `@?<${result!}@?${parameters.join("")}>`;
}

/** The blocks that methods take and give, by class, selector and position, from
 *  0 or `RESULT`: what is in `@?<…>`. */
export type BlockTypes = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<number, string>>>>>
>;

const EXTENSION = ".framework";

/** The headers in a directory. One of a framework can hold a link to itself. */
function headersIn(directory: string, at = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return headersIn(join(directory, entry.name), `${at}${entry.name}/`);
    return entry.name.endsWith(".h") ? [`${at}${entry.name}`] : [];
  });
}

/** `#import` lines for every header of the frameworks that programs can
 *  import, which are those with a module map: the others are for C++ and for
 *  the kernel. A framework's main header is first, as others may need it. */
function imports(directories: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const directory of directories) {
    for (const entry of readdirSync(directory).sort()) {
      const headers = join(directory, entry, "Headers");
      if (
        !entry.endsWith(EXTENSION) ||
        !existsSync(headers) ||
        !existsSync(join(directory, entry, "Modules/module.modulemap"))
      )
        continue;
      const name = basename(entry, EXTENSION);
      const main = `${name}.h`;
      const found = headersIn(realpathSync(headers)).sort();
      out.set(
        name,
        [...found.filter((h) => h === main), ...found.filter((h) => h !== main)].map(
          (h) => `#import <${name}/${h}>`,
        ),
      );
    }
  }
  return out;
}

/** The framework a header is in, the outer one if that is in another. */
function frameworkOf(header: string): string | null {
  const part = header
    .split("/")
    .find((p) => p.endsWith(EXTENSION));
  return part === undefined ? null : basename(part, EXTENSION);
}

/** A line of what `declarations.c` prints, by what it is about. */
type Line =
  | {
      readonly error: string;
      readonly fatal: boolean;
      readonly header: string;
      readonly line: number;
    }
  | {
      readonly class: string;
      readonly superclass?: string;
      readonly inherits?: readonly string[];
      readonly header: string;
    }
  | { readonly protocol: string; readonly header: string }
  | { readonly includes: string; readonly header: string }
  | { readonly declares: string }
  | { readonly owner: string; readonly parameter: string }
  | { readonly owner: string; readonly conforms: string; readonly header: string }
  | {
      readonly owner: string;
      readonly method: string;
      readonly optional: boolean;
      readonly header: string;
      readonly types: readonly HeaderType[];
      readonly encoding?: string;
    }
  | {
      readonly owner: string;
      readonly getter: string;
      readonly setter: string | null;
      readonly header: string;
    };

interface Read {
  readonly lines: readonly Exclude<Line, { readonly error: string }>[];
  /** What Clang could not read, by header. */
  readonly errors: ReadonlyMap<string, string>;
}

async function run(command: readonly string[]): Promise<string> {
  const process = Bun.spawn([...command], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, said, status] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  if (status !== 0) throw new Error(`${basename(command[0]!)} failed:\n${said.slice(0, 4000)}`);
  return out;
}

function passedOn(lines: Read["lines"]): Map<string, string[]> {
  const declaring = new Set<string>();
  const within = new Map<string, Set<string>>();
  for (const line of lines) {
    if ("declares" in line) declaring.add(line.declares);
    const name = "class" in line ? line.class : "protocol" in line ? line.protocol : null;
    if (name !== null && "header" in line)
      within.set(line.header, (within.get(line.header) ?? new Set()).add(name));
  }
  const out = new Map<string, Set<string>>();
  for (const line of lines) {
    if (!("includes" in line) || declaring.has(line.header)) continue;
    const [to, from] = [frameworkOf(line.header), frameworkOf(line.includes)];
    if (to === null || from === null || to === from) continue;
    for (const name of within.get(line.includes) ?? [])
      out.set(to, (out.get(to) ?? new Set()).add(name));
  }
  return new Map([...out].map(([framework, names]) => [framework, [...names].sort()]));
}

/** What all of `lines` say of each class and protocol. */
function collect(lines: Read["lines"]): Declarations {
  const classes = new Map<
    string,
    ClassDeclaration & {
      readonly parameters: string[];
      readonly protocols: string[];
      adopted?: Record<string, string | null>;
    }
  >();
  const protocols = new Map<string, ProtocolDeclaration & { readonly protocols: string[] }>();
  const methods = new Map<string, Declaration>();
  const properties = new Map<string, Property>();
  for (const line of lines) {
    if ("class" in line) {
      if (classes.has(line.class)) continue;
      classes.set(line.class, {
        superclass: line.superclass ?? null,
        inherits: line.inherits ?? [],
        parameters: [],
        protocols: [],
        framework: frameworkOf(line.header),
      });
    } else if ("protocol" in line) {
      if (!protocols.has(line.protocol))
        protocols.set(line.protocol, { protocols: [], framework: frameworkOf(line.header) });
    } else if ("method" in line) {
      const { owner, method: selector, types, optional, header, encoding } = line;
      // A class and a protocol can have one name, `NSObject`.
      const key = `${encoding === undefined ? "class" : "protocol"} ${owner} ${selector}`;
      if (!methods.has(key))
        methods.set(key, {
          owner,
          selector,
          types,
          optional,
          framework: frameworkOf(header),
          ...(encoding === undefined ? {} : { encoding }),
        });
    } else if ("getter" in line) {
      const { owner, getter, setter } = line;
      const key = `${owner} ${getter}`;
      // A category can add the setter.
      properties.set(key, { owner, getter, setter: setter ?? properties.get(key)?.setter ?? null });
    }
  }
  const add = (list: string[], name: string): void => {
    if (!list.includes(name)) list.push(name);
  };
  const adopting = new Map<string, Map<string, (string | null)[]>>();
  // After all classes: a category can be read before its class.
  for (const line of lines) {
    if ("parameter" in line) add(classes.get(line.owner)!.parameters, line.parameter);
    if (!("conforms" in line)) continue;
    // A class and a protocol can have one name, `NSObject`, and its line says
    // only that. The class conforms to the protocol, which refines nothing.
    const owner = classes.get(line.owner) ?? protocols.get(line.owner);
    if (owner) add(owner.protocols, line.conforms);
    if (!classes.has(line.owner)) continue;
    const by = adopting.get(line.owner) ?? new Map<string, (string | null)[]>();
    adopting.set(
      line.owner,
      by.set(line.conforms, [...(by.get(line.conforms) ?? []), frameworkOf(line.header)]),
    );
  }
  for (const [name, by] of adopting) {
    const cls = classes.get(name)!;
    const elsewhere = [...by]
      .filter(([, frameworks]) => !frameworks.includes(cls.framework))
      .map(([protocol, [first]]) => [protocol, first!] as const);
    if (elsewhere.length > 0) cls.adopted = Object.fromEntries(elsewhere);
  }
  return {
    classes,
    protocols,
    methods: [...methods.values()],
    properties: [...properties.values()],
    passedOn: passedOn(lines),
  };
}

/** What the headers in `directories`, which hold frameworks, declare, and what
 *  they include. */
export async function readDeclarations(directories: readonly string[]): Promise<Declarations> {
  const sdk = getActiveSDKPath();
  const work = mkdtempSync(join(tmpdir(), "objc-declarations-"));
  try {
    const clang = developerTool("clang");
    const libraries = join(dirname(dirname(clang)), "lib");
    const tool = join(work, "declarations");
    await run([
      clang,
      "-O1",
      "-Wall",
      "-isysroot",
      sdk,
      join(import.meta.dir, "declarations.c"),
      join(libraries, "libclang.dylib"),
      `-Wl,-rpath,${libraries}`,
      "-o",
      tool,
    ]);
    const read = async (name: string, imported: readonly string[]): Promise<Read> => {
      const file = join(work, `${name}.m`);
      writeFileSync(file, imported.join("\n"));
      const printed = await run([
        tool,
        file,
        "-isysroot",
        sdk,
        "-x",
        "objective-c",
        "-fblocks",
        "-ferror-limit=0",
        "-target",
        `arm64-apple-macos${sdkVersion(sdk) ?? ""}`,
        ...directories.map((d) => `-F${d}`),
      ]);
      const errors = new Map<string, string>();
      const lines: Exclude<Line, { readonly error: string }>[] = [];
      for (const text of printed.split("\n")) {
        if (text === "") continue;
        const line = JSON.parse(text) as Line;
        if (!("error" in line)) lines.push(line);
        else if (line.fatal)
          throw new Error(`Clang cannot read ${line.header}:${line.line}: ${line.error}`);
        else errors.set(line.header, `${line.line}: ${line.error}`);
      }
      return { lines, errors };
    };
    // Of a line that says something of a class or a protocol.
    const headerOf = (line: Read["lines"][number]): string | null =>
      "header" in line && !("includes" in line) ? line.header : null;
    const frameworkOfLine = (line: Read["lines"][number]): string | null => {
      const header = headerOf(line);
      return header === null ? null : frameworkOf(header);
    };
    const wanted = imports(directories);
    const all = await read("all", [...wanted.values()].flat());
    // Some headers cannot be read beside another framework's.
    const wrong = new Set(
      all.lines
        .filter((l) => all.errors.has(headerOf(l) ?? ""))
        .map(frameworkOfLine),
    );
    const alone = await Promise.all(
      [...wrong].map(async (framework) => {
        const again = await read(framework!, wanted.get(framework!)!);
        const bad = again.lines.find(
          (l) => frameworkOfLine(l) === framework && again.errors.has(headerOf(l) ?? ""),
        );
        if (bad)
          throw new Error(
            `Clang cannot read ${headerOf(bad)!}:${again.errors.get(headerOf(bad)!)}`,
          );
        return again.lines.filter((l) => headerOf(l) === null || frameworkOfLine(l) === framework);
      }),
    );
    return collect([
      ...all.lines.filter((l) => headerOf(l) === null || !wrong.has(frameworkOfLine(l))),
      ...alone.flat(),
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

let sdkRead: Promise<Declarations> | null = null;

/** What the SDK's frameworks declare. Takes about five seconds, once. */
export function sdkDeclarations(): Promise<Declarations> {
  return (sdkRead ??= readDeclarations([join(getActiveSDKPath(), "System/Library/Frameworks")]));
}

/** The blocks that methods take and give. */
export function blockTypes(methods: readonly Declaration[]): BlockTypes {
  const out: Record<string, Record<string, Record<number, string>>> = {};
  for (const { owner, selector, types } of methods) {
    types.forEach((type, i) => {
      if (isBlock(type))
        ((out[owner] ??= {})[selector] ??= {})[i + RESULT] ??= encodingOf(type).slice(
          "@?<".length,
          -1,
        );
    });
  }
  return out;
}
