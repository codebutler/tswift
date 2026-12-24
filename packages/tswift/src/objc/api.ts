/**
 * What an Objective-C class or protocol has: which of its methods are a
 * property's, and what each gives.
 *
 * The headers say it (`declarations.ts`), of the class itself, a superclass or
 * a protocol that one of them conforms to. Never of another class that happens
 * to have a method of the same name. What inherits from what is the runtime's
 * answer, as a header leaves out the classes between that are not public.
 */
import type {
  BlockType,
  Declaration,
  Declarations,
  HeaderType,
  ObjectType,
  ParameterType,
  Property,
} from "./declarations";
import { RESULT } from "./encoding";

/** A class the runtime has. */
export interface LoadedClass {
  readonly name: string;
  readonly superclass: string | null;
  /** The framework its wrapper is written for, or null if it gets none. */
  readonly framework: string | null;
  /** Its own methods that a header declares: the selector after `+` or `-`,
   *  and the runtime's encoding of its types. */
  readonly methods: readonly (readonly [selector: string, encoding: string])[];
  /** The same of what other frameworks' categories declare. */
  readonly added?: LoadedClass["methods"];
  /** The declared protocols it conforms to by itself, which is all there is to
   *  know of a class that no header declares. */
  readonly protocols: readonly string[];
}

/** An object that a method gives. Whether it can be nil is always said. */
export type ObjectResult = (ObjectType | ParameterType) & { readonly nullable: boolean };

/** How a property is set: the selector, or null if it cannot be. */
export interface PropertyForm {
  readonly setter: string | null;
}

/** What a member of a class is: a property (`true` if `setName:` sets it, or
 *  what does, or null), or `false`, a method another class has as a property. */
export type MemberForm = boolean | string | null;

export interface TableEntry {
  readonly conforms?: readonly string[];
  readonly members?: Readonly<Record<string, MemberForm>>;
  /** Selectors that a class which conforms need not have. */
  readonly optional?: readonly string[];
}

/** What a program has to know to tell a property from a method. */
export interface MemberTable {
  readonly classes: Readonly<Record<string, TableEntry>>;
  readonly protocols: Readonly<Record<string, TableEntry>>;
}

/** What headers declare, by the class or the protocol: `-frame +alloc`. */
export interface MethodTable {
  readonly classes: Readonly<Record<string, string>>;
  readonly protocols: Readonly<Record<string, string>>;
}

export const ANY_OBJECT: ObjectResult = { object: "id", nullable: true };

export const isObject = (type: HeaderType): type is ObjectType | ParameterType =>
  typeof type !== "string" && !("block" in type);

/** What a header does not say can be nil, but for `init` and its like: Swift
 *  lets that pass unchecked, and nobody could tell. */
export const canBeNil = (type: ObjectType | ParameterType | BlockType): boolean =>
  type.nullable ?? !("object" in type && type.object === "instancetype");

/** The selector that sets a property if its declaration names no other. */
export function defaultSetter(getter: string): string {
  const name = getter.slice(1);
  return `set${name.charAt(0).toUpperCase()}${name.slice(1)}:`;
}

type Substitution = ReadonlyMap<string, HeaderType>;

function substitute(type: HeaderType, by: Substitution): HeaderType {
  if (typeof type === "string") return type;
  if ("block" in type) return { ...type, block: type.block.map((t) => substitute(t, by)) };
  if ("parameter" in type) {
    const to = by.get(type.parameter);
    if (to === undefined)
      return { object: "id", ...(type.nullable === undefined ? {} : { nullable: type.nullable }) };
    return typeof to === "string" || type.nullable === undefined
      ? to
      : { ...to, nullable: type.nullable };
  }
  return type.args ? { ...type, args: type.args.map((t) => substitute(t, by)) } : type;
}

const NONE: Substitution = new Map();

export class Api {
  /** By class or protocol, and then by selector. */
  readonly #methods = new Map<string, Map<string, Declaration>>();
  readonly #ofProtocols = new Map<string, Map<string, Declaration>>();
  readonly #properties = new Map<string, Map<string, Property>>();
  readonly #results = new Map<string, ObjectResult>();
  readonly #forms = new Map<string, PropertyForm | null>();
  readonly #closures = new Map<string, readonly string[]>();
  readonly #lineages = new Map<string, readonly string[]>();
  readonly #encoded = new Map<string, ReadonlyMap<string, string>>();
  /** What an override can give nil for: whoever has the superclass's type was
   *  promised only what that says. */
  readonly #nullable = new Set<string>();
  #unclear: ReadonlySet<string> | null = null;
  #unlike: ReadonlyMap<string, readonly string[]> | null = null;

  constructor(
    readonly declared: Declarations,
    readonly loaded: ReadonlyMap<string, LoadedClass>,
  ) {
    const by = <T>(map: Map<string, Map<string, T>>, owner: string): Map<string, T> => {
      const has = map.get(owner) ?? new Map<string, T>();
      map.set(owner, has);
      return has;
    };
    for (const m of declared.methods) {
      if (m.encoding !== undefined) by(this.#ofProtocols, m.owner).set(m.selector, m);
      const own = by(this.#methods, m.owner);
      // A class conforms to the protocol of its name, and says more.
      if (m.encoding === undefined || !own.has(m.selector)) own.set(m.selector, m);
    }
    for (const p of declared.properties) by(this.#properties, p.owner).set(p.getter, p);
    for (const name of [...declared.classes.keys(), ...declared.protocols.keys()]) {
      const isClass = declared.classes.has(name);
      for (const [selector, m] of this.#methods.get(name) ?? []) {
        const type = m.types[0]!;
        if (!isObject(type) || !canBeNil(type)) continue;
        const above = isClass
          ? this.lineage(name)
              .slice(1)
          : this.refined(name);
        for (const other of above) {
          const overridden = this.#methods
            .get(other)
            ?.get(selector)?.types[0];
          if (overridden === undefined) continue;
          // Who has any object of a root class does not call its `init`.
          if (
            typeof overridden !== "string" &&
            "object" in overridden &&
            overridden.object === "instancetype" &&
            this.#isRoot(other)
          )
            continue;
          this.#nullable.add(`${other} ${selector}`);
        }
      }
    }
  }

  /** A class and what it inherits from, nearest first. */
  lineage(name: string): readonly string[] {
    const known = this.#lineages.get(name);
    if (known) return known;
    const loaded = this.loaded.get(name);
    const above = loaded
      ? loaded.superclass
      : (this.declared.classes.get(name)?.superclass ?? null);
    const out = [name, ...(above === null || above === name ? [] : this.lineage(above))];
    this.#lineages.set(name, out);
    return out;
  }

  /** The protocols that a protocol refines, and those that they do. */
  refined(protocol: string): readonly string[] {
    return this.#closure(this.declared.protocols.get(protocol)?.protocols ?? []);
  }

  #closure(protocols: readonly string[]): readonly string[] {
    const key = protocols.join();
    const known = this.#closures.get(key);
    if (known) return known;
    const out = new Set(protocols);
    for (const p of out)
      for (const q of this.declared.protocols.get(p)?.protocols ?? []) out.add(q);
    const list = [...out];
    this.#closures.set(key, list);
    return list;
  }

  /** Who can declare a member of `owner`, nearest first, by class. */
  #levels(owner: string): readonly (readonly string[])[] {
    if (!this.declared.classes.has(owner) && !this.loaded.has(owner))
      return [
        [owner],
        ...this.refined(owner)
          .map((p) => [p]),
      ];
    return (
      this.lineage(owner)
        .map((c) => [
          c,
          ...this.#closure((this.declared.classes.get(c) ?? this.loaded.get(c))?.protocols ?? []),
        ])
    );
  }

  /** The nearest declaration of a method, whoever makes it. */
  declaration(owner: string, selector: string): Declaration | null {
    return this.#found(owner, selector)?.declaration ?? null;
  }

  /** With what the declaring class is generic over, as `owner` has it. */
  #found(
    owner: string,
    selector: string,
  ): { readonly declaration: Declaration; readonly by: Substitution } | null {
    const levels = this.#levels(owner);
    for (const [at, level] of levels.entries()) {
      for (const name of level) {
        const declaration = this.#methods
          .get(name)
          ?.get(selector);
        if (declaration)
          return {
            declaration,
            by:
              name === level[0]
                ? this.#arguments(
                    levels
                      .slice(0, at + 1)
                      .map((l) => l[0]!),
                  )
                : NONE,
          };
      }
    }
    return null;
  }

  /** What the last class of a lineage is generic over, in terms of the first. */
  #arguments(lineage: readonly string[]): Substitution {
    let by = new Map<string, HeaderType>();
    for (const [i, name] of lineage.entries()) {
      const { parameters = [] } = this.declared.classes.get(name) ?? {};
      const below = i === 0 ? null : this.declared.classes.get(lineage[i - 1]!);
      const next = new Map<string, HeaderType>();
      for (const [n, parameter] of parameters.entries()) {
        if (i === 0) next.set(parameter, { parameter });
        else if (below?.superclass === name && below.inherits.length === parameters.length) {
          const given = below.inherits[n]!;
          next.set(
            parameter,
            below.parameters.includes(given)
              ? substitute({ parameter: given }, by)
              : { object: given },
          );
        }
      }
      by = next;
    }
    return by;
  }

  /** The type of a method's parameter, from 0, or `RESULT`, as `owner` has it. */
  parameter(owner: string, selector: string, index: number): HeaderType | null {
    const found = this.#found(owner, selector);
    const type = found?.declaration.types[index - RESULT];
    return type === undefined ? null : substitute(type, found!.by);
  }

  /** What a method takes, from 0. An override's own type stays if one of it and
   *  the superclass's can be used as the other, which is all that TypeScript
   *  asks of a method; if not, it has that of the superclass. */
  argument(owner: string, selector: string, index: number): HeaderType | null {
    const own = this.parameter(owner, selector, index);
    if (own === null || !isObject(own)) return own;
    const above = this.#above(owner, selector);
    const inherited = above === null ? null : this.argument(above.owner, selector, index);
    const nullable = canBeNil(own);
    if (inherited === null || !isObject(inherited)) return { ...own, nullable };
    const as = substitute(inherited, above!.by);
    if (!isObject(as)) return { ...own, nullable };
    const either = nullable || canBeNil(inherited);
    if (this.fits(as, own)) return { ...own, nullable: either };
    return this.fits(own, as) && !(nullable && !canBeNil(inherited))
      ? { ...own, nullable }
      : { ...as, nullable: either };
  }

  /** The object that a method gives, one the runtime says gives an object. An
   *  override whose own type does not fit the superclass's has that. */
  result(owner: string, selector: string): ObjectResult {
    const key = `${owner} ${selector}`;
    const known = this.#results.get(key);
    if (known) return known;
    const own = this.#own(owner, selector);
    const inherited = this.#inherited(owner, selector);
    const result =
      inherited === null
        ? own
        : {
            ...(this.#fits(selector[0] === "+" ? null : owner, own, inherited) ? own : inherited),
            nullable: own.nullable && inherited.nullable,
          };
    this.#results.set(key, result);
    return result;
  }

  #isRoot(name: string): boolean {
    return this.declared.classes.has(name) && this.lineage(name).length === 1;
  }

  #own(owner: string, selector: string): ObjectResult {
    const found = this.#found(owner, selector);
    const type = found === null ? null : substitute(found.declaration.types[0]!, found.by);
    if (type === null || !isObject(type)) return ANY_OBJECT;
    return {
      ...type,
      nullable: canBeNil(type) || this.#nullable.has(`${found!.declaration.owner} ${selector}`),
    };
  }

  /** What a method gives as it is inherited. */
  #inherited(owner: string, selector: string): ObjectResult | null {
    const above = this.#above(owner, selector);
    if (above === null) return null;
    const result = this.result(above.owner, selector);
    const type = substitute(result, above.by);
    return isObject(type) ? { ...type, nullable: result.nullable } : ANY_OBJECT;
  }

  /** The nearest superclass that declares a method, or the first protocol that
   *  one refines, and what it is generic over in terms of `owner`. */
  #above(
    owner: string,
    selector: string,
  ): { readonly owner: string; readonly by: Substitution } | null {
    const levels = this.#levels(owner);
    const at = levels.findIndex(
      (level, i) =>
        i > 0 &&
        level.some((name) =>
          this.#methods
            .get(name)
            ?.has(selector),
        ),
    );
    if (at < 0) return null;
    const lineage = levels
      .slice(0, at + 1)
      .map((level) => level[0]!);
    return { owner: lineage[at]!, by: this.#arguments(lineage) };
  }

  /** Whether one object can be used as another, whether or not it can be nil. */
  fits(type: HeaderType, as: HeaderType): boolean {
    return this.#fits(null, type, as);
  }

  /** `owner` is what `instancetype` is at least; TypeScript does not know it of
   *  the `Self` that a class's own methods give. */
  #fits(owner: string | null, type: HeaderType, as: HeaderType): boolean {
    if (!isObject(type) || !isObject(as)) return false;
    if ("parameter" in as) return "parameter" in type && type.parameter === as.parameter;
    if (as.object === "id" && !as.protocols) return true;
    if ("parameter" in type) return false;
    if (as.object === "instancetype" || type.object === "id") {
      return (
        type.object === as.object &&
        (as.protocols ?? []).every((p) => this.#conforms(type.protocols ?? [], p))
      );
    }
    const is = type.object === "instancetype" ? owner : type.object;
    if (is === null) return false;
    const lineage = this.lineage(is);
    if (as.object !== "id" && !lineage.includes(as.object)) return false;
    const protocols = [
      ...(type.protocols ?? []),
      ...lineage.flatMap(
        (c) => (this.declared.classes.get(c) ?? this.loaded.get(c))?.protocols ?? [],
      ),
    ];
    if (!(as.protocols ?? []).every((p) => this.#conforms(protocols, p))) return false;
    if (!as.args) return true;
    const names = this.declared.classes.get(as.object)?.parameters ?? [];
    const upwards = this.#arguments(lineage.slice(0, lineage.indexOf(as.object) + 1));
    const own = new Map(
      (this.declared.classes.get(lineage[0]!)?.parameters ?? []).map(
        (name, i): [string, HeaderType] => [name, type.args?.[i] ?? { object: "id" }],
      ),
    );
    return as.args.every((arg, i) =>
      this.#fits(owner, substitute(upwards.get(names[i]!) ?? { object: "id" }, own), arg),
    );
  }

  #conforms(protocols: readonly string[], to: string): boolean {
    return (
      this.#closure(protocols)
        .includes(to)
    );
  }

  /** How a selector that takes nothing is read: as a property, and how that is
   *  set, or null for a method. Where a class and what it inherits from
   *  disagree, the class furthest up decides: an object of the subclass is one
   *  of that class too. */
  property(owner: string, getter: string): PropertyForm | null {
    const key = `${owner} ${getter}`;
    const known = this.#forms.get(key);
    if (known !== undefined) return known;
    const who = this.#levels(owner)
      .toReversed()
      .flat()
      .find(
        (name) =>
          this.#properties
            .get(name)
            ?.has(getter) ||
          this.#methods
            .get(name)
            ?.has(getter),
      );
    const setter =
      who === undefined ||
      !this.#properties
        .get(who)
        ?.has(getter)
        ? undefined
        : (this.#levels(owner)
            .flat()
            .map(
              (name) =>
                this.#properties
                  .get(name)
                  ?.get(getter)?.setter,
            )
            .find((s) => typeof s === "string") ?? null);
    const form = setter === undefined ? null : { setter };
    this.#forms.set(key, form);
    return form;
  }

  /** Whether a class that no header declares has as a method what a subclass
   *  has as a property. An object of the subclass would have it both ways. */
  isUnclear(owner: string, selector: string): boolean {
    this.#unclear ??= new Set(
      [...this.loaded.keys()].flatMap((name) =>
        this.lineage(name)
          .slice(1)
          .filter((above) => !this.declared.classes.has(above))
          .flatMap((above) =>
            (this.loaded.get(above)?.methods ?? [])
              .filter(
                ([selector]) =>
                  this.property(above, selector) === null && this.property(name, selector) !== null,
              )
              .map(([selector]) => `${above} ${selector}`),
          ),
      ),
    );
    return this.#unclear.has(`${owner} ${selector}`);
  }

  /** The property that a selector sets, which is then not a method too. */
  setterOf(owner: string, selector: string): string | null {
    const sets = selector.slice(1);
    for (const name of this.#levels(owner)
      .flat()) {
      for (const { getter, setter } of this.#properties
        .get(name)
        ?.values() ?? []) {
        if (
          setter === sets &&
          getter[0] === selector[0] &&
          this.property(owner, getter)?.setter === sets
        )
          return getter;
      }
    }
    return null;
  }

  /** What a class declares, and the protocols that it conforms to, but not
   *  those that only another framework says it does. */
  declaredBy(name: string): ReadonlySet<string> {
    const { protocols = [], adopted = {} } = this.declared.classes.get(name) ?? {};
    return new Set([
      ...(this.#methods
        .get(name)
        ?.keys() ?? []),
      ...this.#ofAll(protocols.filter((p) => !(p in adopted))),
    ]);
  }

  /** What a class has by the protocols that a category of `framework` says it
   *  conforms to, and not otherwise. */
  adopted(name: string, framework: string | null): readonly string[] {
    const by = Object.entries(this.declared.classes.get(name)?.adopted ?? {})
      .filter(([, from]) => from === framework)
      .map(([p]) => p);
    if (by.length === 0) return [];
    const own = this.declaredBy(name);
    return (
      this.#ofAll(by)
        .filter((selector) => !own.has(selector))
    );
  }

  #ofAll(protocols: readonly string[]): readonly string[] {
    return (
      this.#closure(protocols)
        .flatMap((p) => [
          ...(this.#ofProtocols
            .get(p)
            ?.keys() ?? []),
        ])
    );
  }

  /** The classes that conform to a protocol and are not one in TypeScript: the
   *  runtime does not have all of it, or what is a property in one is a method
   *  in the other. Not those that inherit from another of them. */
  unlike(protocol: string): readonly string[] {
    this.#unlike ??= this.#findUnlike();
    return this.#unlike.get(protocol) ?? [];
  }

  #findUnlike(): ReadonlyMap<string, readonly string[]> {
    const out = new Map<string, string[]>();
    for (const [name, { protocols }] of this.declared.classes) {
      if (!this.loaded.has(name)) continue;
      for (const protocol of this.#closure(protocols)) {
        const isUnlike = [protocol, ...this.refined(protocol)]
          .flatMap((p) => this.members(p))
          .some(
            ({ selector, optional }) =>
              selector.startsWith("-") &&
              (this.encoding(name, selector) === null
                ? !optional
                : (this.property(name, selector) === null) !==
                  (this.property(protocol, selector) === null)),
          );
        if (isUnlike) out.set(protocol, [...(out.get(protocol) ?? []), name]);
      }
    }
    return new Map(
      [...out].map(([protocol, names]) => [
        protocol,
        names
          .filter(
            (name) =>
              !this.lineage(name)
                .slice(1)
                .some((above) => names.includes(above)),
          )
          .sort(),
      ]),
    );
  }

  /** What a protocol declares, as the headers have it. */
  members(protocol: string): readonly Declaration[] {
    return [
      ...(this.#ofProtocols
        .get(protocol)
        ?.values() ?? []),
    ];
  }

  /** The runtime's encoding of a method that `owner` has or inherits. One that
   *  a class in a header has from one that is in none is not among them, as the
   *  file of the first says nothing of the second. */
  encoding(owner: string, selector: string): string | null {
    const isDeclared = this.declared.classes.has(owner);
    for (const name of this.lineage(owner)) {
      if (isDeclared && !this.declared.classes.has(name)) continue;
      const found = this.#encodings(name)
        .get(selector);
      if (found !== undefined) return found;
    }
    return null;
  }

  #encodings(name: string): ReadonlyMap<string, string> {
    const known =
      this.#encoded.get(name) ??
      new Map([...(this.loaded.get(name)?.added ?? []), ...(this.loaded.get(name)?.methods ?? [])]);
    this.#encoded.set(name, known);
    return known;
  }

  /** Whether a class has a method only by a protocol, and just as `superclass`
   *  has it: a class often names a protocol again that it inherits. */
  isInherited(owner: string, superclass: string, selector: string): boolean {
    if (
      this.#methods
        .get(owner)
        ?.has(selector) ||
      this.encoding(superclass, selector) === null
    )
      return false;
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    return (
      same(this.result(owner, selector), this.#inherited(owner, selector)) &&
      same(this.property(owner, selector), this.property(superclass, selector)) &&
      this.setterOf(owner, selector) === this.setterOf(superclass, selector)
    );
  }

  /** What `owner` gives a superclass that is generic, in its own terms. */
  inheritedArguments(owner: string, superclass: string): readonly HeaderType[] {
    const lineage = this.lineage(owner);
    const by = this.#arguments(lineage.slice(0, lineage.indexOf(superclass) + 1));
    return (this.declared.classes.get(superclass)?.parameters ?? []).map(
      (name) => by.get(name) ?? { object: "id" },
    );
  }

  /** Every method that the headers declare, for a program that overrides some. */
  methodTable(): MethodTable {
    const all = (of: ReadonlyMap<string, unknown>): Record<string, string> =>
      Object.fromEntries(
        [...of.keys()]
          .sort()
          .map(
            (name) =>
              [
                name,
                [
                  ...(this.#methods
                    .get(name)
                    ?.keys() ?? []),
                ].join(" "),
              ] as const,
          )
          .filter(([, methods]) => methods !== ""),
      );
    return { classes: all(this.declared.classes), protocols: all(this.declared.protocols) };
  }

  /** All that the headers say of what is a property, for a program. */
  table(): MemberTable {
    const properties = new Set(this.declared.properties.map((p) => p.getter));
    const entry = (name: string, conforms: readonly string[]): TableEntry => {
      const members: Record<string, MemberForm> = {};
      const own = this.#properties.get(name);
      for (const { getter, setter } of own?.values() ?? [])
        members[getter] = setter === defaultSetter(getter) || setter;
      for (const selector of this.#methods
        .get(name)
        ?.keys() ?? [])
        if (properties.has(selector) && !own?.has(selector)) members[selector] = false;
      const optional = [
        ...(this.#methods
          .get(name)
          ?.values() ?? []),
      ]
        .filter((m) => m.optional)
        .map((m) => m.selector);
      return {
        ...(conforms.length > 0 ? { conforms } : {}),
        ...(Object.keys(members).length > 0 ? { members } : {}),
        ...(optional.length > 0 ? { optional } : {}),
      };
    };
    const all = (
      of: ReadonlyMap<string, { readonly protocols: readonly string[] }>,
    ): Record<string, TableEntry> =>
      Object.fromEntries(
        [...of]
          .map(([name, { protocols }]) => [name, entry(name, protocols)] as const)
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    return { classes: all(this.declared.classes), protocols: all(this.declared.protocols) };
  }
}
