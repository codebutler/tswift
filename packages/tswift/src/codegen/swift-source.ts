/**
 * Swift types as Swift source, for the functions that `client-library.ts`
 * writes. Made from demangled types, so nothing here reads Swift.
 */
import {
  child,
  nominalName,
  parametersFromTree,
  UnsupportedType,
  type TreeNode,
} from "./swift-type";

/** A generic parameter, by the name its declaration gives it. */
export interface GenericName {
  readonly name: string;
  /** `each T`. */
  readonly isPack?: true;
}

export interface TypeWriter {
  /** What Swift calls the type, or the protocol, that the tree calls `name`. */
  readonly name: (name: string, isProtocol?: boolean) => string;
  /** The associated types a protocol names, `protocol P<A, B>`. */
  readonly primary: (name: string) => readonly string[];
  /** Generic parameters by depth, then index. */
  readonly generics: readonly (readonly GenericName[])[];
  /** `some P`, for the result of a function that does not say which type it is. */
  readonly opaque?: (index: number) => string;
  /** Whether a generic parameter is of what cannot be copied, `T: ~Copyable`. */
  readonly isNoncopyable?: (depth: number, index: number) => boolean;
  /** What stands for a generic parameter, where not its name. */
  readonly standIn?: (depth: number, index: number) => string | null;
}

const NOMINALS = new Set([
  "Structure",
  "Enum",
  "Class",
  "Protocol",
  "TypeAlias",
  "OtherNominalType",
]);
const FUNCTIONS = new Set([
  "FunctionType",
  "NoEscapeFunctionType",
  "AutoClosureType",
  "EscapingAutoClosureType",
  "ThinFunctionType",
  "CFunctionPointer",
  "ObjCBlock",
  "EscapingObjCBlock",
]);
const CONVENTIONS: Readonly<Record<string, string>> = {
  __proto__: null!,
  ThinFunctionType: "thin",
  CFunctionPointer: "c",
  ObjCBlock: "block",
  EscapingObjCBlock: "block",
};
/** What a parameter says of its argument besides its type. */
const SPECIFIERS: Readonly<Record<string, string>> = {
  __proto__: null!,
  InOut: "inout",
  Owned: "__owned",
  Shared: "__shared",
  Isolated: "isolated",
  Sending: "sending",
};
/** `InvertibleProtocolKind` (include/swift/ABI/InvertibleProtocols.def). */
const INVERTIBLE = ["Copyable", "Escapable"];

/** The node inside `Type` and what a mangling wraps one in. */
export function unwrapped(node: TreeNode): TreeNode {
  return node.kind === "Type" || node.kind === "TypeMangling" || node.kind === "Global"
    ? unwrapped(node.children.at(-1)!)
    : node;
}

export const isFunction = (node: TreeNode): boolean => FUNCTIONS.has(node.kind);
export const isAutoclosure = (node: TreeNode): boolean =>
  node.kind === "AutoClosureType" || node.kind === "EscapingAutoClosureType";
/** A parameter's type without its specifiers. */
export function unspecified(node: TreeNode): TreeNode {
  const inner = unwrapped(node);
  return inner.kind in SPECIFIERS ? unspecified(inner.children[0]!) : inner;
}
/** The specifiers a parameter has. */
export function specifiers(node: TreeNode): string[] {
  const inner = unwrapped(node);
  return inner.kind in SPECIFIERS ? [inner.kind, ...specifiers(inner.children[0]!)] : [];
}

/** Every generic parameter in a type, as `[depth, index]`. */
export function* genericsIn(node: TreeNode): Generator<readonly [number, number]> {
  if (node.kind === "DependentGenericParamType")
    yield [node.children[0]!.index!, node.children[1]!.index!];
  else for (const c of node.children) yield* genericsIn(c);
}

/** What a function may do besides returning: `async throws(E)`. */
export function effects(fn: TreeNode, w: TypeWriter): string {
  const typed = child(fn, "TypedThrowsAnnotation");
  return (
    [
      child(fn, "AsyncAnnotation") ? "async" : "",
      typed
        ? `throws(${typeSource(typed.children[0]!, w)})`
        : child(fn, "ThrowsAnnotation")
          ? "throws"
          : "",
    ]
      .filter((e) => e !== "")
      .join(" ")
  );
}

export function resultOf(fn: TreeNode): TreeNode {
  return child(fn, "ReturnType")!.children[0]!;
}

export const isVoid = (node: TreeNode): boolean => {
  const inner = unwrapped(node);
  return inner.kind === "Tuple" && inner.children.length === 0;
};

/** The words for who owns an argument. A symbol has the same letter for several,
 *  and none for what a function does by default. */
const OWNERSHIP = ["consuming", "borrowing", "__owned", "__shared"] as const;
export type Ownership = { readonly [Word in (typeof OWNERSHIP)[number]]?: true };

/** A parameter as a function declares it: `inout T`, `@escaping () -> T`, `T...`. */
export function parameterSource(node: TreeNode, w: TypeWriter, declared: Ownership = {}): string {
  if (node.kind === "TupleElement") return `${typeSource(child(node, "Type")!, w)}...`;
  const inner = unspecified(node);
  const said = specifiers(node);
  const ownership = OWNERSHIP.find((word) => declared[word]);
  const written = [
    ...(ownership ? [ownership] : []),
    ...said
      .filter((s) => !ownership || (s !== "Owned" && s !== "Shared"))
      .map((s) => SPECIFIERS[s]!),
  ];
  if (written.length > 0)
    return [
      ...written.filter((s) => s !== "sending"),
      ...written.filter((s) => s === "sending"),
      parameterSource(inner, w),
    ].join(" ");
  if (!isFunction(inner)) return typeSource(inner, w);
  const attributes = [
    isAutoclosure(inner) ? "@autoclosure" : "",
    ["FunctionType", "EscapingAutoClosureType"].includes(inner.kind) ? "@escaping" : "",
  ];
  return (
    [...attributes, typeSource(inner, w)]
      .filter((s) => s !== "")
      .join(" ")
  );
}

/** A parameter in the type of a function. It has to say how it takes what cannot
 *  be copied, though the symbol does not when that is `borrowing`. */
function closureParameter(node: TreeNode, w: TypeWriter): string {
  const inner = unwrapped(node);
  const isNoncopyable =
    inner.kind === "DependentGenericParamType" &&
    w.isNoncopyable?.(inner.children[0]!.index!, inner.children[1]!.index!);
  return parameterSource(node, w, isNoncopyable ? { borrowing: true } : {});
}

function functionSource(node: TreeNode, w: TypeWriter): string {
  const actor = child(node, "GlobalActorFunctionType");
  const convention = CONVENTIONS[node.kind];
  const known = new Set([
    "GlobalActorFunctionType",
    "ConcurrentFunctionType",
    "IsolatedAnyFunctionType",
    "NonIsolatedCallerFunctionType",
    "SendingResultFunctionType",
    "ThrowsAnnotation",
    "TypedThrowsAnnotation",
    "AsyncAnnotation",
    "ArgumentTuple",
    "ReturnType",
  ]);
  const odd = node.children.find((c) => !known.has(c.kind));
  if (odd) throw new UnsupportedType(`${odd.kind} in a function's type`);
  return (
    [
      convention ? `@convention(${convention})` : "",
      actor ? `@${typeSource(actor.children[0]!, w)}` : "",
      child(node, "ConcurrentFunctionType") ? "@Sendable" : "",
      child(node, "IsolatedAnyFunctionType") ? "@isolated(any)" : "",
      child(node, "NonIsolatedCallerFunctionType") ? "nonisolated(nonsending)" : "",
      `(${parametersFromTree(node)
        .map((p) => closureParameter(p, w))
        .join(", ")})`,
      effects(node, w),
      "->",
      child(node, "SendingResultFunctionType") ? "sending" : "",
      typeSource(resultOf(node), w),
    ]
      .filter((s) => s !== "")
      .join(" ")
  );
}

/** Whether `.Type` after it would go with only part of it. */
function isLoose(node: TreeNode, w: TypeWriter): boolean {
  const inner = unwrapped(node);
  if (inner.kind === "DependentGenericParamType") {
    const [depth, index] = [inner.children[0]!.index!, inner.children[1]!.index!];
    return Boolean(w.standIn?.(depth, index)) || w.generics[depth]?.[index]?.isPack === true;
  }
  return (
    isFunction(inner) ||
    inner.kind.startsWith("ProtocolList") ||
    inner.kind === "ConstrainedExistential" ||
    inner.kind === "OpaqueType"
  );
}
const closed = (node: TreeNode, w: TypeWriter): string =>
  isLoose(node, w) ? `(${typeSource(node, w)})` : typeSource(node, w);

/** Whether a type is generic, or in one that is. */
const isGeneric = (node: TreeNode): boolean =>
  node.kind.startsWith("BoundGeneric") ||
  (node.children[0] !== undefined && NOMINALS.has(node.kind) && isGeneric(node.children[0])) ||
  (node.kind === "Type" && isGeneric(node.children[0]!)) ||
  (node.kind === "Extension" && isGeneric(node.children[1]!));

/** The one letter a mangling has for each layout (`NodePrinter`, lib/Demangling/NodePrinter.cpp:3042). */
const LAYOUTS: Readonly<Record<string, string>> = {
  __proto__: null!,
  U: "_UnknownLayout",
  R: "_RefCountedObject",
  N: "_NativeRefCountedObject",
  C: "AnyObject",
  D: "_NativeClass",
  T: "_Trivial",
};

/** What a declaration requires of a type. */
export interface Requirement {
  readonly about: TreeNode;
  /** All of it. */
  readonly node: TreeNode;
  /** As a `where` clause has it, `T: P`. */
  readonly text: string;
  /** What it says the type inherits or conforms to. */
  readonly bound?: string;
  /** What it takes back that goes without saying, `Copyable` of `T: ~Copyable`. */
  readonly inverse?: string;
}

/** A requirement on `about`, `rule` being what follows it: `: P`, `== T`. */
export function requirement(
  node: TreeNode,
  rule: string,
  w: TypeWriter,
  more: Pick<Requirement, "bound" | "inverse"> = {},
): Requirement {
  const about = node.kind.endsWith("Requirement") ? node.children[0]! : node;
  const isPack = [...genericsIn(about)].some(([d, i]) => w.generics[d]?.[i]?.isPack);
  return { about, node, text: `${isPack ? "repeat " : ""}${typeSource(about, w)}${rule}`, ...more };
}

/** What a `DependentGenericSignature` requires. */
export function requirementsOf(signature: TreeNode | undefined, w: TypeWriter): Requirement[] {
  return (signature?.children ?? []).flatMap((r): Requirement[] => {
    const value = r.children[1];
    switch (r.kind) {
      case "DependentGenericParamCount":
      case "DependentGenericParamPackMarker":
      case "DependentGenericParamValueMarker":
        return [];
      // The compiler finds this from the types that use the packs together.
      case "DependentGenericSameShapeRequirement":
        return [];
      case "DependentGenericConformanceRequirement": {
        const inner = unwrapped(value!);
        const bound =
          inner.kind === "Protocol" ? w.name(nominalName(inner), true) : typeSource(inner, w);
        return [requirement(r, `: ${bound}`, w, { bound })];
      }
      case "DependentGenericSameTypeRequirement":
        return [requirement(r, ` == ${typeSource(value!, w)}`, w)];
      case "DependentGenericInverseConformanceRequirement": {
        const inverse = INVERTIBLE[value!.index!]!;
        return [requirement(r, `: ~Swift::${inverse}`, w, { inverse })];
      }
      case "DependentGenericLayoutRequirement": {
        const layout = LAYOUTS[value!.text!];
        if (layout === undefined) throw new UnsupportedType(`the layout ${value!.text}`);
        return [requirement(r, `: ${layout}`, w)];
      }
      default:
        throw new UnsupportedType(r.kind);
    }
  });
}

/** A type as Swift source. */
export function typeSource(node: TreeNode, w: TypeWriter): string {
  const each = (nodes: readonly TreeNode[]): string =>
    nodes
      .map((n) => typeSource(n, w))
      .join(", ");
  const protocols = (list: TreeNode): string[] =>
    list.children[0]!.children.map((p) => w.name(nominalName(p), true));
  const any = (parts: readonly string[]): string =>
    parts.length === 0 ? "Any" : `any ${parts.join(" & ")}`;
  /** The protocols of `any P & Q`, and its superclass. */
  const composed = (list: TreeNode): string[] => {
    switch (list.kind) {
      case "ProtocolList":
        return protocols(list);
      case "ProtocolListWithAnyObject":
        return [...protocols(list.children[0]!), "AnyObject"];
      case "ProtocolListWithClass":
        return [typeSource(list.children[1]!, w), ...protocols(list.children[0]!)];
      case "ConstrainedExistential": {
        const given = new Map<string, TreeNode>();
        const inverses: string[] = [];
        for (const r of list.children[1]!.children) {
          const [about, value] = r.children;
          const kind =
            r.kind === "DependentGenericInverseConformanceRequirement"
              ? INVERTIBLE[value!.index!]
              : undefined;
          const member =
            r.kind === "DependentGenericSameTypeRequirement" ? unwrapped(about!) : undefined;
          if (kind !== undefined) inverses.push(`~${kind}`);
          else if (member?.kind === "DependentMemberType")
            given.set(member.children[1]!.children[0]!.text!, value!);
          else throw new UnsupportedType(`any P with a ${r.kind}`);
        }
        const inner = unwrapped(list.children[0]!);
        const named = inner.children[0]!.children.map((p) => {
          const name = nominalName(p);
          const primary = given.size > 0 ? w.primary(name) : [];
          const types = primary.flatMap((t) => {
            const type = given.get(t);
            given.delete(t);
            return type ? [type] : [];
          });
          if (types.length > 0 && types.length !== primary.length)
            throw new UnsupportedType("any P with only some of its associated types given");
          return `${w.name(name, true)}${types.length > 0 ? `<${each(types)}>` : ""}`;
        });
        if (given.size > 0)
          throw new UnsupportedType(
            `any P with ${[...given.keys()].join(", ")} given, which P does not name`,
          );
        return [...named, ...inverses];
      }
      default:
        throw new UnsupportedType(list.kind);
    }
  };
  if (FUNCTIONS.has(node.kind)) return functionSource(node, w);
  switch (node.kind) {
    case "Type":
    case "TypeMangling":
    case "Global":
      return typeSource(node.children.at(-1)!, w);
    case "Structure":
    case "Enum":
    case "Class":
    case "TypeAlias":
    case "OtherNominalType": {
      const outer = node.children[0]!;
      if (!isGeneric(outer)) return w.name(nominalName(node));
      return `${typeSource(outer.kind === "Extension" ? outer.children[1]! : outer, w)}.${node.children[1]!.text!}`;
    }
    case "BoundGenericStructure":
    case "BoundGenericEnum":
    case "BoundGenericClass":
    case "BoundGenericOtherNominalType":
      return `${typeSource(node.children[0]!, w)}<${each(node.children[1]!.children)}>`;
    case "DependentGenericParamType": {
      const [depth, index] = [node.children[0]!.index!, node.children[1]!.index!];
      const standIn = w.standIn?.(depth, index);
      if (standIn) return standIn;
      const found = w.generics[depth]?.[index];
      if (!found) throw new UnsupportedType(`a generic parameter without a name`);
      return found.isPack ? `each ${found.name}` : found.name;
    }
    case "DependentMemberType": {
      const ref = node.children[1]!;
      // A parameter's own name, whatever stands for it elsewhere.
      const { standIn: _, ...named } = w;
      return `${closed(node.children[0]!, named)}.${ref.children.find((c) => c.kind === "Identifier")?.text ?? ref.text!}`;
    }
    case "Metatype":
      return `${closed(node.children.at(-1)!, w)}.Type`;
    case "ExistentialMetatype": {
      const all = composed(unwrapped(node.children.at(-1)!));
      return all.length === 0
        ? "Any.Type"
        : `any ${all.length > 1 ? `(${all.join(" & ")})` : all[0]}.Type`;
    }
    case "Tuple": {
      const elements = node.children.map((e) => {
        const name = child(e, "TupleElementName")?.text;
        return `${name === undefined ? "" : `${name}: `}${typeSource(child(e, "Type")!, w)}`;
      });
      return `(${elements.join(", ")})`;
    }
    case "Pack":
      return each(node.children);
    case "PackExpansion":
      return `repeat ${typeSource(node.children[0]!, w)}`;
    case "ProtocolList":
    case "ProtocolListWithAnyObject":
    case "ProtocolListWithClass":
    case "ConstrainedExistential":
      return any(composed(node));
    case "OpaqueType": {
      if (!w.opaque) throw new UnsupportedType("another function's some P");
      return w.opaque(node.children.find((c) => c.kind === "Index")?.index ?? 0);
    }
    case "DynamicSelf":
      return "Self";
    case "Weak":
    case "Unowned":
    case "Unmanaged":
      return typeSource(node.children[0]!, w);
    case "InOut":
    case "Owned":
    case "Shared":
    case "Isolated":
    case "Sending":
      return parameterSource(node, w);
    default:
      throw new UnsupportedType(node.kind);
  }
}
