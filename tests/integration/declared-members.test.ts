/**
 * Whether what the generated declarations promise is there at run time: every
 * function's symbol, every type it mentions, and every member of every type.
 * It is a promise only for what this system has, which can be older than the SDK.
 */
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { functionCatalog as catalog } from "tswift/_functions";
import type { CatalogFunction } from "tswift/internal/codegen/function-catalog";
import { namesOf } from "tswift/internal/codegen/declarations";
import { parameterCount } from "tswift/internal/runtime/generic-metadata";
import type { SwiftType } from "tswift/internal/codegen/swift-type";
import { compareVersions, macOSVersion } from "tswift/internal/runtime/os-version";
import { sharedRuntime } from "tswift/internal/runtime/shared";
import { extensions, swift } from "tswift/internal/swiftui/swift";
import { clientLibrary } from "tswift/internal/native-library";
import { declaredModules, declaredTypes, type DeclaredType } from "../helpers/declared-types";

setDefaultTimeout(120_000);

const { types } = swift;
const isHere = ({ introduced }: { readonly introduced?: string | undefined }): boolean =>
  introduced === undefined || compareVersions(macOSVersion(), introduced) >= 0;
const isProtocol = (name: string): boolean =>
  (catalog.descriptors[name]?.kind ?? catalog.imported[name]) === "protocol";
const functions = Object.entries(catalog.functions)
  .flatMap(([context, byName]) =>
    Object.entries(byName)
      .flatMap(([name, all]) => all.map((fn) => ({ context, name, fn }))),
  );

const { dl } = sharedRuntime();
const libraries = catalog.frameworks.map((f) => dl.openFramework(f));
const isFound = ({ client, symbol, async }: CatalogFunction): boolean =>
  (client === undefined ? libraries : [dl.open(clientLibrary(client))]).some(
    (l) => dl.resolve(l, async ? `${symbol}Tu` : symbol) !== 0n,
  );

let declared: Map<string, DeclaredType>;
beforeAll(async () => {
  await Promise.all(declaredModules().map((m) => import(`tswift/${m}`)));
  declared = declaredTypes();
});

test("every function that this system has can be found", () => {
  const missing = functions
    .filter(({ fn }) => isHere(fn) && !isFound(fn))
    .map(({ context, name }) => `${context}.${name}`);
  expect(missing).toEqual([]);
});

test("every type that a function mentions is described", () => {
  const names = new Set(
    functions
      .filter(({ fn }) => isHere(fn))
      .flatMap(({ fn }) =>
        [fn.result, ...fn.params.map((p) => p.type)].flatMap((t) => [...namesOf(t)]),
      ),
  );
  const missing = [...names].filter((n) =>
    n.startsWith("__C.") && !catalog.descriptors[n]
      ? !isProtocol(n) && types.importedMetadata(n.slice("__C.".length)) === null
      : // One that no library exports is a protocol for the compiler only, such as
        // `Sendable`: the generator leaves out what needs any other.
        catalog.descriptors[n] !== undefined &&
        types.isAvailable(n) &&
        types.descriptor(n) === null,
  );
  expect(missing).toEqual([]);
});

/** What a holder of a value has, whatever the value is. */
const HOLDER = new Set(["_ptr", "_swiftValue", "metadata", "prototype"]);

/** The function `$name` is `name`, beside a property of that name. */
const plain = (name: string): string => (name.startsWith("$") ? name.slice(1) : name);

const STATIC = "static ";

/** Whether `type`, one of what is declared as `context`, is without a member. */
function lacks(context: string, type: bigint, member: string): boolean {
  if (member.startsWith(STATIC)) {
    const name = plain(member.slice(STATIC.length));
    return !(
      swift.isContext(`${context}.${name}`) ||
      swift.statics(context, name).length > 0 ||
      swift.enumCaseKind(context, name) !== null ||
      swift.inheritedStatics(type, name).length > 0
    );
  }
  const name = plain(member);
  return !(
    extensions.has(name) ||
    swift.typeMembers(type, name).length > 0 ||
    (catalog.imported[context] &&
      swift
        .structFields(context)
        ?.some((f) => f.name === name))
  );
}

const lacking = (context: string, type: bigint, { statics, members }: DeclaredType): string[] =>
  [
    ...Object.keys(members),
    ...Object.keys(statics)
      .filter((n) => isHere({ introduced: catalog.caseVersions[context]?.[n] }))
      .map((n) => STATIC + n),
  ].filter((m) => !HOLDER.has(m.replace(STATIC, "")) && lacks(context, type, m));

const isGeneric = (context: string): boolean =>
  types.isAvailable(context) && types.isGeneric(context);

test("a type has every member that it is said to have", () => {
  const missing: string[] = [];
  let checked = 0;
  for (const [context, type] of declared) {
    if (isProtocol(context) || !types.isAvailable(context) || isGeneric(context)) continue;
    const metadata = swift.knownType(context, []);
    // A namespace that no library describes, such as a module's.
    if (metadata === null) {
      if (catalog.descriptors[context] || catalog.imported[context]) missing.push(context);
      continue;
    }
    checked++;
    missing.push(...lacking(context, metadata, type).map((m) => `${context}: ${m}`));
  }
  expect(missing).toEqual([]);
  expect(checked).toBeGreaterThan(1900);
});

/** What a generic type is with `pick` of these for each parameter, from those
 *  that conform to what every function of the type requires of it. */
function* instances(
  context: string,
  of: readonly bigint[],
  pick: (fits: readonly bigint[], parameters: number) => readonly bigint[],
): Generator<bigint> {
  const own = Object.values(catalog.functions[context] ?? {})
    .flat();
  const requires = (f: CatalogFunction, i: number): string[] =>
    f.requirements.flatMap((r) =>
      r.k === "conforms" && catalog.descriptors[r.protocol] && placeOf(f, r.type) === i
        ? [r.protocol]
        : [],
    );
  const fits = Array.from({ length: parameterCount(types.descriptor(context)!) }, (_, i) => {
    const required = (own[0] ? requires(own[0], i) : []).filter((p) =>
      own.every((f) => requires(f, i).includes(p)),
    );
    return of.filter((t) => required.every((p) => types.witness(t, p) !== 0n));
  });
  for (const args of product(fits.map((f) => pick(f, fits.length)))) {
    try {
      yield types.nominal(context, args);
    } catch (e) {
      if (
        !(e instanceof Error) ||
        !/ does not conform to what the type requires$| takes any number of types$| takes a number as a parameter$/.test(
          e.message,
        )
      )
        throw e;
    }
  }
}

/**
 * Types to put into generic ones. A generic type's members can depend on what
 * it is of, so it has one if it has it with some of these: a few usual ones,
 * and then as few as conform to every protocol that some type does, a generic
 * one made of these included.
 */
function samples(generic: readonly string[]): bigint[] {
  const plainTypes = [...declared.keys()]
    .filter(
      (n) => catalog.descriptors[n] && !isProtocol(n) && types.isAvailable(n) && !isGeneric(n),
    )
    .map((n) => types.nominal(n, []));
  const open = new Set(
    Object.keys(catalog.descriptors)
      .filter((n) => isProtocol(n) && types.isAvailable(n)),
  );
  const newIn = (t: bigint): string[] => [...open].filter((p) => types.witness(t, p) !== 0n);
  const [int, text, string, byte, float, never] = [
    "Swift.Int",
    "SwiftUI.Text",
    "Swift.String",
    "Swift.UInt8",
    "Swift.Float",
    "Swift.Never",
  ].map((n) => types.nominal(n, [])) as [bigint, bigint, bigint, bigint, bigint, bigint];
  const array = (of: bigint): bigint => types.nominal("Swift.Array", [of]);
  const out = [int, array(int), text, string, array(string), byte, array(byte), float, never];
  for (const t of out) for (const p of newIn(t)) open.delete(p);
  const add = (from: Iterable<bigint>): boolean => {
    const before = out.length;
    for (const t of from) {
      const more = newIn(t);
      if (more.length > 0) out.push(t);
      for (const p of more) open.delete(p);
    }
    return out.length > before;
  };
  add(plainTypes);
  while (
    add(
      generic.flatMap((n) => [
        ...instances(n, out, (fits, parameters) => fits.slice(0, parameters > 2 ? 5 : 14)),
      ]),
    )
  );
  return out;
}

/** The generic types that no choice of `samples` makes, so whose members nobody
 *  has looked for. They need two types that fit each other, as `Table`'s rows
 *  and columns and most of `PredicateExpressions` do; one that is in no library,
 *  such as an app's own `NSViewRepresentable`; a number; or any number of types. */
const NOT_MADE = new Set([
  "_MapKit_SwiftUI._DefaultAnnotatedMapContent",
  ...[
    "AnimatableValues",
    "FileDocumentConfiguration",
    "NSGestureRecognizerRepresentableContext",
    "NSViewControllerRepresentableContext",
    "NSViewRepresentableContext",
    "ReferenceFileDocumentConfiguration",
    "Table",
    "TableColumn",
    "TableForEachContent",
    "TableOutlineGroupContent",
    "TupleContent",
    "_ConditionalTraitWritingModifier",
    "_ControlWidgetAdaptor",
    "_LayoutTrait",
    "_PagingView",
    "_ScrollableLayoutView",
    "_TextRendererViewModifier",
    "_TraitWritingModifier",
  ].map((n) => `SwiftUI.${n}`),
  "SwiftUI.AttributedTextFormatting.TupleDefinition",
  "Swift.InlineArray",
  ...[
    "LanguageModelSession.DynamicProfileModifierContent",
    "LanguageModelSession.ModifiedDynamicProfile",
    "TupleDynamicInstructions",
  ].map((n) => `FoundationModels.${n}`),
  "CoreTransferable.CodableRepresentation",
  ...["Expression", "FloatingPointParseStrategy", "IntegerParseStrategy", "Predicate"].map(
    (n) => `Foundation.${n}`,
  ),
  ...[
    "Arithmetic",
    "ClosedRange",
    "CollectionContainsCollection",
    "CollectionIndexSubscript",
    "CollectionRangeSubscript",
    "Comparison",
    "ExpressionEvaluate",
    "Filter",
    "FloatDivision",
    "IntDivision",
    "IntRemainder",
    "PredicateEvaluate",
    "Range",
    "RangeExpressionContains",
    "SequenceAllSatisfy",
    "SequenceContains",
    "SequenceContainsWhere",
    "SequenceMaximum",
    "SequenceMinimum",
    "SequenceStartsWith",
    "StringCaseInsensitiveCompare",
    "StringContainsRegex",
    "StringLocalizedCompare",
    "StringLocalizedStandardContains",
    "UnaryMinus",
  ].map((n) => `Foundation.PredicateExpressions.${n}`),
  ...["SubscriptionOptionGroup", "SubscriptionOptionSection", "TupleStoreContent"].map(
    (n) => `_StoreKit_SwiftUI.${n}`,
  ),
  "Charts.BuilderTuple",
]);

test("a generic type has every member, of something", () => {
  const generic = [...declared.keys()].filter((n) => !isProtocol(n) && isGeneric(n));
  const all = samples(generic);
  const missing: string[] = [],
    unmade: string[] = [];
  for (const context of generic) {
    let left: string[] | undefined;
    const attempt = (made: Iterable<bigint>): void => {
      for (const type of made) {
        left =
          left?.filter((m) => lacks(context, type, m)) ??
          lacking(context, type, declared.get(context)!);
        if (left.length === 0) return;
      }
    };
    attempt(
      instances(context, all, (fits, parameters) => (parameters > 2 ? fits.slice(0, 5) : fits)),
    );
    // One of more types is what they are: `ForEach` a tab, where its rows are.
    const from = new Set(
      (left ?? [])
        .flatMap((m) => swift.declaring(plain(m.replace(STATIC, ""))))
        .filter((c) => isProtocol(c) && types.isAvailable(c)),
    );
    for (const protocol of from)
      attempt(
        instances(context, all, (fits) => [
          ...fits
            .filter((t) => types.witness(t, protocol) !== 0n)
            .slice(0, 3),
          ...fits.slice(0, 2),
        ]),
      );
    if (left) missing.push(...left.map((m) => `${context}: ${m}`));
    else unmade.push(context);
  }
  expect(missing).toEqual(
    [
      // There, where three of its five parameters are made of each other, which no
      // choice here has.
      "SwiftUI.OutlineGroup: static _makeRows",
      "SwiftUI.OutlineGroup: static _tableRowCount",
      // Never there: `SIMD` has these for numbers, and this one is of `Bool`. The
      // declarations list what a protocol gives only some types for all of them, as
      // members of values too, and reading one says what it needs.
      "Swift.SIMDMask: static one",
      "Swift.SIMDMask: static zero",
    ].filter((m) => generic.includes(m.slice(0, m.indexOf(":")))),
  );
  expect(unmade.filter((n) => !NOT_MADE.has(n))).toEqual([]);
});

function* product<T>([first, ...rest]: readonly (readonly T[])[]): Generator<T[]> {
  if (!first) {
    yield [];
    return;
  }
  for (const value of first) for (const others of product(rest)) yield [value, ...others];
}

/** Which parameter a type is, counting those of the types around it first. */
const placeOf = (fn: CatalogFunction, type: SwiftType): number | null =>
  type.k === "param"
    ? fn.generics
        .slice(0, type.depth)
        .reduce((a, b) => a + b, type.index)
    : null;
