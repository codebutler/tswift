/** The files for classes, and the TypeScript types of what methods give. */
import { canBeNil, isObject, type Api, type LoadedClass } from "./api";
import { encodingOf, isBlock, type BlockType, type HeaderType } from "./declarations";
import {
  parseEncoding,
  RESULT,
  resultType,
  whyUnpassable,
  type CType,
  type ObjCSignature,
  type StructLayout,
} from "./encoding";
import { identifier, objcToTS, selectorToParamNames, selectorToTSName } from "./names";
import { fieldNames } from "./struct-shapes";

export const OBJECT = "{ readonly _ptr: bigint }";

/** Where what is in the runtime's own headers goes. */
export const RUNTIME = "ObjCRuntime";

/** Where the types that generated files refer to are written. */
export class Places {
  /** Classes whose file cannot have their name: Matter has classes that differ
   *  from another only in case, and most disks do not tell their files apart. */
  readonly #renamed = new Map<string, string>();

  /** `frameworks` are those being generated, and `installed` all that could be:
   *  the SDK has some that this system lacks, such as ARKitCore. */
  constructor(
    private readonly api: Api,
    private readonly frameworks: ReadonlySet<string>,
    private readonly installed: ReadonlySet<string>,
  ) {
    const taken = new Set<string>();
    for (const name of [
      ...new Set([...api.declared.classes.keys(), ...api.loaded.keys()]),
    ].sort()) {
      const framework = this.class(name);
      if (framework === null) continue;
      let file = identifier(name);
      while (taken.has(`${framework}/${file}`.toLowerCase())) file += "_";
      taken.add(`${framework}/${file}`.toLowerCase());
      if (file !== identifier(name)) this.#renamed.set(name, file);
    }
  }

  /** What the file of a class is called. */
  classFile(name: string): string {
    return this.#renamed.get(name) ?? identifier(name);
  }

  /** The framework a class's wrapper is in, or null if it has none. The headers
   *  say it, but one that the runtime does not have gets none. A framework that
   *  is not being generated now is taken to be there. */
  class(name: string): string | null {
    const loaded = this.api.loaded.get(name);
    if (loaded?.framework) return loaded.framework;
    const declared = this.api.declared.classes.get(name);
    if (!declared) return null;
    const framework = declared.framework ?? RUNTIME;
    return this.frameworks.has(framework) || !this.installed.has(framework) ? null : framework;
  }

  /** The framework a protocol's type is in: the headers have all there is. */
  protocol(name: string): string | null {
    const declared = this.api.declared.protocols.get(name);
    const framework = declared ? (declared.framework ?? RUNTIME) : null;
    return framework !== null && this.installed.has(framework) ? framework : null;
  }

  /** What the functions are called that make an object of a protocol. */
  implementationName(protocol: string): string {
    const name = `${identifier(protocol)}Impl`;
    return this.class(name) === null ? name : `${name}_`;
  }

  /** Swift's name for a protocol where a class has the same one. */
  protocolName(name: string): string {
    return this.class(name) === null ? identifier(name) : `${identifier(name)}Protocol`;
  }
}

/** The types of one file, and what it has to import for them. */
export class FileTypes {
  readonly #imports = new Map<string, Set<string>>();

  /** `up` is what leads from the file to `generated/objc/`, and `self` the
   *  class or protocol that needs no import. */
  constructor(
    private readonly api: Api,
    private readonly places: Places,
    private readonly framework: string,
    private readonly up: string,
    private self: string,
  ) {}

  /** Go on in the module of another class, which has that class's name. TypeScript
   *  finds a module to add to only if the file imports it. */
  within(cls: string): void {
    this.self = identifier(cls);
    const module = `${this.up}${this.places.class(cls)}/${this.places.classFile(cls)}`;
    this.#imports.set(module, this.#imports.get(module) ?? new Set());
  }

  #from(module: string, name: string): string {
    const names = this.#imports.get(module) ?? new Set<string>();
    this.#imports.set(module, names.add(name));
    return name;
  }

  class(name: string, suffix = ""): string | null {
    const framework = this.places.class(name);
    if (framework === null) return null;
    const id = identifier(name);
    return id === this.self
      ? `${id}${suffix}`
      : this.#from(`${this.up}${framework}/${this.places.classFile(name)}`, `${id}${suffix}`);
  }

  protocol(name: string): string | null {
    const framework = this.places.protocol(name);
    if (framework === null) return null;
    const id = this.places.protocolName(name);
    return id === this.self
      ? id
      : this.#from(`${this.up}${framework}/protocols/${identifier(name)}`, id);
  }

  /** An object that conforms to all of `protocols`, or `also` one of a class
   *  that does and that TypeScript would not take for one. */
  #conforming(protocols: readonly string[], also: boolean): string[] {
    return protocols.flatMap((protocol) => {
      const type = this.protocol(protocol);
      if (type === null) return [];
      const classes = also
        ? this.api
            .unlike(protocol)
            .map((name) => this.class(name))
            .filter((name) => name !== null)
        : [];
      return [classes.length === 0 ? type : `(${[type, ...classes].join(" | ")})`];
    });
  }

  /** An object. `self` is what the receiver's own class is called, and `scope`
   *  the class whose parameters have a name here. `isGiven`: to Objective-C. */
  object(type: HeaderType, self: string, scope: string | null, isGiven = false): string {
    if (typeof type === "string" || "block" in type) return OBJECT;
    if ("parameter" in type)
      return scope !== null &&
        this.parameters(scope)
          .has(type.parameter)
        ? this.parameters(scope)
            .get(type.parameter)!
        : OBJECT;
    if (type.object === "instancetype") return self;
    const protocols = this.#conforming(type.protocols ?? [], isGiven);
    if (type.object === "id") return protocols.length > 0 ? protocols.join(" & ") : OBJECT;
    const cls = this.class(type.object);
    if (cls === null) return protocols.length > 0 ? protocols.join(" & ") : OBJECT;
    const { parameters = [] } = this.api.declared.classes.get(type.object) ?? {};
    const args =
      type.args?.length === parameters.length
        ? type.args.map((arg) => this.orNull(arg, self, scope))
        : [];
    return [
      args.some((arg) => arg !== OBJECT) ? `${cls}<${args.join(", ")}>` : cls,
      ...protocols,
    ].join(" & ");
  }

  /** What stands for an object that Objective-C is given: one of its class, and
   *  a string for an `NSString`. An array does not have to be known to hold
   *  what the header says: one that was made here says nothing, and in
   *  Objective-C it is then taken for any. */
  accepted(type: HeaderType | null, scope: string | null): string {
    if (type === null || !isObject(type)) return `${OBJECT} | string | null`;
    const { args: _, ...bare } = "object" in type ? type : { ...type, args: undefined };
    const isText = "parameter" in type || this.api.fits({ object: "NSString" }, bare);
    return [
      this.object(bare, OBJECT, scope, true),
      ...(isText ? ["string"] : []),
      ...(canBeNil(type) ? ["null"] : []),
    ].join(" | ");
  }

  orNull(type: HeaderType, self: string, scope: string | null): string {
    return `${this.object(type, self, scope)}${typeof type !== "string" && type.nullable === true ? " | null" : ""}`;
  }

  /** What a class is generic over, by its name in the header. `bun compile`
   *  refuses a parameter that nothing uses unless its name has a `_`, which
   *  also keeps it from hiding a class (`SCContentSharingPickerConfiguration`
   *  calls one `NSCopying`). */
  parameters(cls: string): ReadonlyMap<string, string> {
    const { parameters = [] } = this.api.declared.classes.get(cls) ?? {};
    return new Map(parameters.map((name) => [name, `_${name}`]));
  }

  imports(): string[] {
    return (
      [...this.#imports]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([module, names]) => {
          const at = `${this.up}${this.framework}/`;
          return `import type { ${[...names].sort().join(", ")} } from "${module.startsWith(at) && !module.includes("/protocols/") && this.up === "../" ? `./${module.slice(at.length)}` : module}";`;
        })
    );
  }
}

/** A struct that a method gives. It is a copy, so setting a field of it would
 *  change nothing. */
function structType(layout: StructLayout): string {
  if (layout.fields.length === 1) return objcToTS(layout.fields[0]!);
  const names = fieldNames(layout);
  return `{ ${layout.fields.map((t, i) => `readonly ${names[i]!}: ${objcToTS(t)}`).join("; ")} }`;
}

function structArgument(layout: StructLayout): string {
  const list = `[${layout.fields.map((f) => (f === "double" || f === "float" ? "number" : "bigint")).join(", ")}]`;
  return layout.fields.length > 1 ? `${list} | ${structType(layout)}` : list;
}

/** What a TypeScript function is given when Objective-C calls it. */
export function givenType(
  type: CType,
  header: HeaderType | null,
  types: FileTypes,
  scope: string | null,
): string {
  if (typeof type !== "string") return structType(type);
  if (type === "object" && header !== null && isObject(header))
    return `${types.object(header, OBJECT, scope)}${canBeNil(header) ? " | null" : ""}`;
  if (type === "object" || type === "class") return `${OBJECT} | null`;
  if (type === "block" && header !== null && isBlock(header)) {
    const fn = calledFunction(header, types, scope);
    return fn === null ? "bigint" : canBeNil(header) ? `(${fn}) | null` : fn;
  }
  return type === "cstring" ? "string | null" : objcToTS(type);
}

/** What such a function can give back. */
export function answerType(
  type: CType,
  header: HeaderType | null,
  types: FileTypes,
  scope: string | null,
): string {
  if (typeof type !== "string")
    return type.fields.length > 1 ? structArgument(type) : structType(type);
  if (type === "object") return types.accepted(header, scope);
  if (type === "class") return `${OBJECT} | null`;
  if (type === "block" && header !== null && isBlock(header)) {
    const fn = blockFunction(header, types, scope);
    return fn === null ? "bigint" : canBeNil(header) ? `(${fn}) | null` : fn;
  }
  if (type === "int64" || type === "uint64") return "number | bigint";
  // Memory that has to outlive the call.
  return type === "cstring" ? "bigint" : objcToTS(type);
}

/** How the types of a block are passed, or null if one cannot be. */
function partsOf({
  block,
}: BlockType): readonly { readonly type: CType; readonly header: HeaderType }[] | null {
  const all = block.map((header) => {
    const sig = signature(`${encodingOf(header)}@:`);
    return sig === null || sig.approximate || (isBlock(header) && partsOf(header) === null)
      ? null
      : { type: resultType(sig), header };
  });
  return all.every((part) => part !== null) ? all : null;
}

/** Whether a block can be called, and written in TypeScript. */
export const isPassable = (block: BlockType): boolean => partsOf(block) !== null;

const parameterName = (i: number): string => String.fromCharCode(97 + i);

/** The function that TypeScript calls for a block, or null if nothing can. */
function calledFunction(header: BlockType, types: FileTypes, scope: string | null): string | null {
  const parts = partsOf(header);
  if (parts === null) return null;
  const [result, ...parameters] = parts;
  const accepts = ({ header: h }: { readonly header: HeaderType }): string =>
    argumentType(signature(`v@:${encodingOf(h)}`)!, 0, h, types, scope);
  return `(${parameters.map((p, i) => `${parameterName(i)}: ${accepts(p)}`).join(", ")}) => ${givenType(result!.type, result!.header, types, scope)}`;
}

/** The function that stands for a block, or null if its type cannot be passed. */
function blockFunction(header: BlockType, types: FileTypes, scope: string | null): string | null {
  const parts = partsOf(header);
  if (parts === null) return null;
  const [result, ...parameters] = parts;
  return `(${parameters.map((p, i) => `${parameterName(i)}: ${givenType(p.type, p.header, types, scope)}`).join(", ")}) => ${answerType(result!.type, result!.header, types, scope)}`;
}

/** What a parameter accepts: what the runtime also converts, a string to an
 *  NSString, a function to a block, null to nil and a struct's fields in order.
 *  `header` is its type there. */
function argumentType(
  sig: ObjCSignature,
  index: number,
  header: HeaderType | null,
  types: FileTypes,
  scope: string | null,
): string {
  const layout = sig.structArgs?.get(index);
  if (layout) return structArgument(layout);
  const type = sig.args[index]!;
  if (type === "object") return types.accepted(header, scope);
  if (type === "block") {
    if (header === null || !isBlock(header))
      return "bigint | ((...args: never[]) => unknown) | null";
    const fn = blockFunction(header, types, scope);
    return fn === null ? "bigint | null" : `bigint | (${fn}) | null`;
  }
  if (type === "cstring") return "string | bigint";
  return objcToTS(type);
}

const parsed = new Map<string, ObjCSignature | null>();

/** Null for one whose types nothing here can pass. Methods with `...` are for
 *  `objcVarArgs`. */
export function signature(encoding: string): ObjCSignature | null {
  const known = parsed.get(encoding);
  if (known !== undefined) return known;
  let sig: ObjCSignature | null = null;
  if (!encoding.includes("...")) {
    try {
      sig = parseEncoding(encoding);
    } catch {
      /* A type that no code stands for. */
    }
  }
  parsed.set(encoding, sig);
  return sig;
}

/** The members of an interface: by name, what is written for each. A method
 *  has a line for each of its selectors, `copy` and `copy:`. */
export type Members = ReadonlyMap<string, readonly string[]>;

/** A method, with how the runtime encodes its types. */
export interface Method {
  readonly selector: string;
  readonly encoding: string;
  readonly optional?: boolean;
}

/** The members that `owner` has by those of `methods` with `sign`. `inherited`
 *  has the encodings of what it inherits. */
export function membersOf(
  api: Api,
  types: FileTypes,
  owner: string,
  sign: "+" | "-",
  methods: readonly Method[],
  inherited: (selector: string) => string | null,
): Members {
  const self = sign === "-" ? "this" : "Self";
  const scope = sign === "-" && api.declared.classes.has(owner) ? owner : null;
  const parse = ({
    selector,
    encoding,
    optional,
  }: Method): (readonly [string, ObjCSignature, boolean])[] => {
    const sig = signature(encoding);
    return sig === null || whyUnpassable(selector, sig) !== null
      ? []
      : [[selector, sig, optional ?? false]];
  };
  const own = methods.filter(({ selector }) => selector.startsWith(sign));
  const has = new Set(own.map(({ selector }) => selector));
  // A class can make a property that it inherits one that can be set.
  const getters = own.flatMap(({ selector, optional }): Method[] => {
    const getter = api.setterOf(owner, selector);
    const encoding = getter === null || has.has(getter) ? null : inherited(getter);
    return encoding === null ? [] : [{ selector: getter!, encoding, optional }];
  });
  const all = [...own, ...getters].flatMap(parse);
  const kindOf = (encoding: string | null): string | null =>
    encoding === null ? null : (signature(encoding)?.returnType ?? null);
  const result = (selector: string, sig: ObjCSignature): string => {
    // `-zone` is memory for any object, and an object for one of Model I/O's.
    // TypeScript has to be told that it is both.
    const above = kindOf(inherited(selector));
    const type = resultOf(selector, sig);
    return above === null ||
      signature(inherited(selector)!)!.structReturn ||
      objcToTS(above) === objcToTS(sig.returnType)
      ? type
      : `(${type}) & ${objcToTS(above)}`;
  };
  const resultOf = (selector: string, sig: ObjCSignature): string => {
    if (sig.structReturn) return structType(sig.structReturn);
    if (sig.returnType === "block")
      return givenType("block", api.parameter(owner, selector, RESULT), types, scope);
    if (sig.returnType !== "object")
      return sig.returnType === "class" ? `${OBJECT} | null` : objcToTS(sig.returnType);
    const given = api.result(owner, selector);
    return `${types.object(given, self, scope)}${given.nullable ? " | null" : ""}`;
  };
  const isProperty = (selector: string): boolean => api.property(owner, selector) !== null;
  const properties = new Map(
    all
      .filter(([, sig]) => sig.args.length === 0)
      .flatMap(([selector, sig, optional]) => {
        const form = api.property(owner, selector);
        return form === null ? [] : [[selector, { sig, optional, setter: form.setter }] as const];
      }),
  );
  const out = new Map<string, readonly string[]>();
  for (const [selector, { sig, optional, setter }] of properties) {
    const name = selector.slice(1);
    const type = result(selector, sig);
    const mark = optional ? "?" : "";
    // TypeScript cannot write that one which may be missing accepts more.
    const accepts =
      setter === null
        ? null
        : optional
          ? type
          : argumentType(
              {
                ...sig,
                args: [sig.returnType],
                ...(sig.structReturn ? { structArgs: new Map([[0, sig.structReturn]]) } : {}),
              },
              0,
              api.argument(owner, `${sign}${setter}`, 0),
              types,
              scope,
            );
    if (accepts === null) out.set(name, [`readonly ${name}${mark}: ${type};`]);
    else if (accepts === type) out.set(name, [`${name}${mark}: ${type};`]);
    else
      out.set(name, [
        `get ${name}(): ${type}; set ${name}(${selectorToParamNames(setter!)[0]!}: ${accepts});`,
      ]);
  }
  const byName = new Map<string, Map<string, readonly [ObjCSignature, boolean]>>();
  for (const [selector, sig, optional] of all) {
    if (properties.has(selector) || api.setterOf(owner, selector) !== null) continue;
    const name = selectorToTSName(selector.slice(1));
    // `font_` is `font:` where `font` is a property.
    const free = isProperty(`${sign}${name}`) ? `${name}_` : name;
    const has = byName.get(free) ?? new Map<string, readonly [ObjCSignature, boolean]>();
    byName.set(free, has.set(selector, [sig, optional]));
  }
  for (const [name, selectors] of byName) {
    // One of the superclass that has the same name is there too.
    for (const other of [`${sign}${name}`, `${sign}${name}:`]) {
      const encoding = selectors.has(other) || isProperty(other) ? null : inherited(other);
      const sig = encoding === null ? null : signature(encoding);
      if (sig && whyUnpassable(other, sig) === null) selectors.set(other, [sig, false]);
    }
    const mayLack = [...selectors.values()].some(([, optional]) => optional);
    out.set(
      name,
      [...selectors]
        .sort(([a], [b]) => a.length - b.length)
        .map(([selector, [sig]]) => {
          const names = selectorToParamNames(selector.slice(1));
          const parameters = sig.args.map(
            (_, i) =>
              `${names[i] ?? `arg${i}`}: ${argumentType(sig, i, api.argument(owner, selector, i), types, scope)}`,
          );
          return `${name}${mayLack ? "?" : ""}(${parameters.join(", ")}): ${result(selector, sig)};`;
        }),
    );
  }
  return out;
}

export const HEADER = "// Generated by tswift/objc/fw-codegen-cli.ts. Do not edit.";

/** The file for a class that the runtime has. */
export function classFile(api: Api, places: Places, cls: LoadedClass): string {
  const name = identifier(cls.name);
  const types = new FileTypes(api, places, cls.framework!, "../", name);
  // The nearest with a wrapper, and for a class in a header, one that is too.
  // What those between have is written here, or is not known.
  const lineage = api.lineage(cls.name);
  const isDeclared = api.declared.classes.has(cls.name);
  const at = lineage.findIndex(
    (c, i) => i > 0 && places.class(c) !== null && (!isDeclared || api.declared.classes.has(c)),
  );
  const own = isDeclared
    ? cls.methods
    : lineage
        .slice(0, at < 0 ? undefined : at)
        .flatMap((c) => api.loaded.get(c)?.methods ?? []);
  const above = at < 0 ? null : lineage[at]!;
  const inheritedEncoding = (selector: string): string | null =>
    above === null ? null : api.encoding(above, selector);
  const methods = [...new Map(own.toReversed())]
    .map(([selector, encoding]) => ({ selector, encoding }))
    .filter(({ selector }) => !api.isUnclear(cls.name, selector))
    .filter(
      ({ selector, encoding }) =>
        above === null ||
        !api.isInherited(cls.name, above, selector) ||
        signature(encoding)?.returnType !== signature(inheritedEncoding(selector)!)?.returnType,
    );
  const instance = membersOf(api, types, cls.name, "-", methods, inheritedEncoding);
  const statics = membersOf(api, types, cls.name, "+", methods, inheritedEncoding);

  const parameters = [
    ...types
      .parameters(cls.name)
      .values(),
  ];
  const generic =
    parameters.length > 0
      ? `<${parameters.map((p) => `${p} extends ${OBJECT} = ${OBJECT}`).join(", ")}>`
      : "";
  const inherited =
    above === null
      ? ""
      : (() => {
          const args = api
            .inheritedArguments(cls.name, above)
            .map((arg) => types.object(arg, name, cls.name));
          return ` extends ${types.class(above)!}${args.some((arg) => arg !== OBJECT) ? `<${args.join(", ")}>` : ""}`;
        })();
  const inheritedStatics = above === null ? "" : ` extends ${types.class(above, "Static")!}<Self>`;
  const reserved = new Set(["alloc", "wrap", "metadata", "prototype", "new", "_ptr"]);
  const lines = [
    `export interface ${name}${generic}${inherited} {`,
    // The root of a hierarchy has what all objects have.
    ...(above === null ? ["  readonly _ptr: bigint;"] : []),
    ...[...instance]
      .filter(([member]) => member !== "_ptr")
      .flatMap(([, lines]) => lines.map((line) => `  ${line}`)),
    "}",
    "",
    `export interface ${name}Static<Self = ${name}>${inheritedStatics} {`,
    ...(above === null
      ? [
          // `metadata` is the class as a Swift type, once the Swift layer is loaded.
          "  readonly _ptr: bigint;",
          "  readonly metadata: bigint;",
          // For `class … extends`, whose objects `alloc` makes as well.
          "  readonly prototype: Self;",
          "  alloc<T>(this: { readonly prototype: T }): T;",
          ...(own.some(([selector]) => selector === "+new")
            ? ["  new (): Self;", `  "new"<T>(this: { readonly prototype: T }): T;`]
            : []),
          // "retained" is for a reference that the caller owns and gives away.
          `  wrap<T>(this: { readonly prototype: T }, object: bigint | ${OBJECT}, ownership?: "retained"): T;`,
        ]
      : []),
    ...[...statics]
      .filter(([member]) => !reserved.has(member))
      .flatMap(([, lines]) => lines.map((line) => `  ${line}`)),
    "}",
    "",
    `export const ${name}: ${name}Static = w<${name}Static>(${JSON.stringify(cls.name)});`,
    "",
  ];
  return [HEADER, `import { w } from "./_runtime";`, ...types.imports(), "", ...lines].join("\n");
}

/** What a framework's categories add to the classes of others. A program has
 *  them if it imports anything of the framework, as in Swift. */
export function categoryTypes(
  api: Api,
  places: Places,
  framework: string,
  categories: Readonly<Record<string, LoadedClass["methods"]>>,
): string[] {
  const types = new FileTypes(api, places, framework, "../", "");
  const blocks = Object.entries(categories)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([cls, methods]) => {
      const home = places.class(cls);
      if (home === null || home === framework) return [];
      types.within(cls);
      const above =
        api
          .lineage(cls)
          .find((c, i) => i > 0 && api.declared.classes.has(c)) ?? null;
      const added = methods.map(([selector, encoding]) => ({ selector, encoding }));
      const own = new Map(api.loaded.get(cls)?.methods ?? []);
      const encoding = (selector: string): string | null =>
        own.get(selector) ?? (above === null ? null : api.encoding(above, selector));
      const interfaces = (
        [
          ["-", "", types.parameters(cls)],
          ["+", "Static", new Map([["Self", "Self"]])],
        ] as const
      ).flatMap(([sign, suffix, parameters]) => {
        const members = [...membersOf(api, types, cls, sign, added, encoding).values()].flat();
        const generic = parameters.size > 0 ? `<${[...parameters.values()].join(", ")}>` : "";
        return members.length === 0
          ? []
          : [
              `  interface ${identifier(cls)}${suffix}${generic} {`,
              ...members.map((line) => `    ${line}`),
              "  }",
            ];
      });
      return interfaces.length === 0
        ? []
        : [`declare module "../${home}/${places.classFile(cls)}" {`, ...interfaces, "}"];
    });
  return blocks.length === 0 ? [] : [...types.imports(), "", ...blocks, ""];
}
