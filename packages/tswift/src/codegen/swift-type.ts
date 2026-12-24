/**
 * Swift types as data.
 *
 * Two readers produce them: `parseTypeTree` from a demangled symbol, which is
 * exact, and `parseTypeText` from an interface declaration. A symbol says what
 * a function's types are; the interface says what its defaults are. Rendering
 * both with `typeKey` is how a declaration finds its symbol.
 */

export type SwiftType =
  /** A struct, enum, class or protocol-less nominal, by qualified name. */
  | {
      readonly k: "nominal";
      readonly name: string;
      readonly args?: readonly SwiftType[];
      /** Passed by address wherever it appears in a signature. */
      readonly byAddress?: true;
      /** A parameter written `T...`: an array to the function, any number of
       *  arguments to its caller. */
      readonly variadic?: true;
    }
  /** A generic parameter: depth 0 is the enclosing context, 1 the method. One
   *  bound to a class is a reference, and passed as one. */
  | { readonly k: "param"; readonly depth: number; readonly index: number; readonly direct?: true }
  /** An associated type, `base.name`. */
  | {
      readonly k: "member";
      readonly base: SwiftType;
      readonly name: string;
      readonly protocol?: string;
      readonly direct?: true;
    }
  | {
      readonly k: "function";
      readonly params: readonly SwiftType[];
      readonly result: SwiftType;
      readonly escaping: boolean;
      readonly autoclosure?: true;
      readonly throws?: true;
      /** Which arguments become its own, `(consuming T) -> …`. */
      readonly consumes?: readonly number[];
      /** What it throws, `throws(E)`, when not any error. */
      readonly thrown?: SwiftType;
      readonly async?: true;
      /** Its first argument is the actor to run on: `nonisolated(nonsending)`. */
      readonly nonsending?: true;
      /** The result builder its body is written with, where nothing required
       *  of `result` says which. */
      readonly builder?: string;
    }
  | { readonly k: "tuple"; readonly elements: readonly SwiftType[] }
  | { readonly k: "metatype"; readonly of: SwiftType }
  /** `any P & Q`, or `Any` with no protocols. */
  | {
      readonly k: "existential";
      readonly protocols: readonly string[];
      readonly superclass?: SwiftType;
      readonly direct?: true;
    }
  | { readonly k: "inout"; readonly of: SwiftType }
  /** The result of a function returning `some P`, or of one called by
   *  evaluating its body, which decides it; `type` is then what it declares. */
  | { readonly k: "opaque"; readonly protocols?: readonly string[]; readonly type?: SwiftType }
  | { readonly k: "self" };

export type Requirement =
  | { readonly k: "conforms"; readonly type: SwiftType; readonly protocol: string }
  | { readonly k: "same"; readonly type: SwiftType; readonly to: SwiftType }
  | { readonly k: "layout"; readonly type: SwiftType }
  /** `T: SomeClass`. Nothing is passed for it. */
  | { readonly k: "superclass"; readonly type: SwiftType; readonly to: SwiftType };

export const VOID: SwiftType = { k: "tuple", elements: [] };

/** What `T...` declares. */
export const variadic = (of: SwiftType): SwiftType => ({
  k: "nominal",
  name: "Swift.Array",
  args: [of],
  variadic: true,
});

export class UnsupportedType extends Error {}

// ── Demangled trees ─────────────────────────────────────────────

/** One node of `swift-demangle -tree-only`. */
export interface TreeNode {
  readonly kind: string;
  readonly text?: string;
  readonly index?: number;
  readonly children: readonly TreeNode[];
}

/** Read the trees `swift-demangle -tree-only` prints, one per input line. */
export function parseTrees(output: string): TreeNode[] {
  const roots: TreeNode[] = [];
  let stack: { depth: number; children: TreeNode[] }[] = [];
  for (const line of output.split("\n")) {
    const m = /^( *)kind=(\w+)(?:, text="(.*)")?(?:, index=(\d+))?$/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length / 2;
    const children: TreeNode[] = [];
    const node: TreeNode = {
      kind: m[2]!,
      children,
      ...(m[3] !== undefined ? { text: m[3] } : {}),
      ...(m[4] !== undefined ? { index: Number(m[4]) } : {}),
    };
    if (depth === 0) {
      roots.push(node);
      stack = [];
    } else {
      stack.length = depth;
      stack[depth - 1]!.children.push(node);
    }
    stack[depth] = { depth, children };
  }
  return roots;
}

export function child(node: TreeNode, kind: string): TreeNode | undefined {
  return node.children.find((c) => c.kind === kind);
}

const NOMINAL = new Set([
  "Structure",
  "Enum",
  "Class",
  "Protocol",
  "TypeAlias",
  "OtherNominalType",
]);

/** `Module.Outer.Inner` for a nominal's node. */
export function nominalName(node: TreeNode): string {
  if (node.kind === "Module") return node.text!;
  if (node.kind === "Extension") return nominalName(node.children[1]!);
  if (node.kind === "Type") return nominalName(node.children[0]!);
  if (node.kind.startsWith("BoundGeneric")) return nominalName(node.children[0]!);
  if (!NOMINAL.has(node.kind)) throw new UnsupportedType(`${node.kind} as a type's context`);
  const name = node.children[1]!;
  const text = name.text ?? name.children.find((c) => c.text)?.text;
  if (text === undefined) throw new UnsupportedType(`unnamed ${node.kind}`);
  return `${nominalName(node.children[0]!)}.${text}`;
}

export function typeFromTree(node: TreeNode): SwiftType {
  switch (node.kind) {
    case "Type":
    case "Shared":
    case "Owned":
    case "Sending":
    case "Isolated":
      return typeFromTree(node.children[0]!);
    // How a stored property holds an object: `weak`, `unowned`, `unowned(unsafe)`.
    case "Weak":
    case "Unowned":
    case "Unmanaged":
      return typeFromTree(node.children[0]!);
    case "InOut":
      return { k: "inout", of: typeFromTree(node.children[0]!) };
    case "Structure":
    case "Enum":
    case "Class":
    case "TypeAlias": {
      const args = contextArguments(node);
      return { k: "nominal", name: nominalName(node), ...(args.length > 0 ? { args } : {}) };
    }
    case "BoundGenericStructure":
    case "BoundGenericEnum":
    case "BoundGenericClass": {
      const own = node.children[1]!.children.map(typeFromTree);
      return {
        k: "nominal",
        name: nominalName(node),
        args: [...contextArguments(node.children[0]!), ...own],
      };
    }
    case "DependentGenericParamType":
      return { k: "param", depth: node.children[0]!.index!, index: node.children[1]!.index! };
    case "DependentMemberType": {
      const ref = node.children[1]!;
      const protocol = ref.children.find((c) => c.kind === "Type");
      return {
        k: "member",
        base: typeFromTree(node.children[0]!),
        name: ref.children.find((c) => c.kind === "Identifier")?.text ?? ref.text!,
        ...(protocol ? { protocol: nominalName(protocol) } : {}),
      };
    }
    case "Metatype":
      return { k: "metatype", of: typeFromTree(node.children.at(-1)!) };
    case "Tuple":
      return {
        k: "tuple",
        elements: node.children.map((e) => {
          if (child(e, "VariadicMarker")) throw new UnsupportedType("variadic element");
          return typeFromTree(child(e, "Type")!);
        }),
      };
    case "ProtocolList":
      return { k: "existential", protocols: node.children[0]!.children.map(nominalName) };
    case "ProtocolListWithAnyObject":
      return {
        k: "existential",
        protocols: [...node.children[0]!.children[0]!.children.map(nominalName), "Swift.AnyObject"],
      };
    case "ProtocolListWithClass":
      return {
        k: "existential",
        protocols: node.children[0]!.children[0]!.children.map(nominalName),
        superclass: typeFromTree(node.children[1]!),
      };
    case "FunctionType":
    case "NoEscapeFunctionType":
    case "AutoClosureType":
    case "EscapingAutoClosureType": {
      const result = child(node, "ReturnType")!.children[0]!;
      const thrown = child(node, "TypedThrowsAnnotation");
      const consumes = parametersFromTree(node).flatMap((p, i) => (takesOwnership(p) ? [i] : []));
      return {
        k: "function",
        ...(consumes.length > 0 ? { consumes } : {}),
        params: parametersFromTree(node).map((p) =>
          p.kind === "TupleElement" ? variadic(typeFromTree(child(p, "Type")!)) : typeFromTree(p),
        ),
        result: typeFromTree(result),
        escaping: node.kind === "FunctionType" || node.kind === "EscapingAutoClosureType",
        ...(node.kind.endsWith("AutoClosureType") ? { autoclosure: true as const } : {}),
        ...(thrown || child(node, "ThrowsAnnotation") ? { throws: true as const } : {}),
        ...(thrown ? { thrown: typeFromTree(thrown.children[0]!) } : {}),
        ...(child(node, "AsyncAnnotation") ? { async: true as const } : {}),
        ...(child(node, "NonIsolatedCallerFunctionType") ? { nonsending: true as const } : {}),
      };
    }
    case "BuiltinTypeName":
      return { k: "nominal", name: node.text! };
    case "OpaqueReturnType":
    case "OpaqueType":
      return { k: "opaque" };
    case "DynamicSelf":
      return { k: "self" };
    default:
      throw new UnsupportedType(node.kind);
  }
}

/** Whether a parameter is declared to take ownership of its argument, or null
 *  if it does as its function does: an initializer takes ownership, any other
 *  function borrows (`DefaultInitializerConventions`, `DefaultConventions`,
 *  lib/SIL/IR/SILFunctionType.cpp:3407). `sending` counts as `__owned`. */
export function takesOwnership(node: TreeNode): boolean | null {
  if (node.kind === "Owned" || node.kind === "Sending") return true;
  if (node.kind === "Shared") return false;
  return node.kind === "Type" || node.kind === "Isolated" || node.kind === "TupleElement"
    ? takesOwnership(node.children.at(-1)!)
    : null;
}

/** A function type's parameters: the type of each, or the whole element where
 *  it is variadic. */
export function parametersFromTree(node: TreeNode): readonly TreeNode[] {
  const args = child(node, "ArgumentTuple")!.children[0]!.children[0]!;
  return args.kind === "Tuple"
    ? args.children.map((e) => (child(e, "VariadicMarker") ? e : child(e, "Type")!))
    : [args];
}

/** Generic arguments a nested type takes from the types around it. */
function contextArguments(node: TreeNode): SwiftType[] {
  if (node.kind === "Type") return contextArguments(node.children[0]!);
  // `Foundation.Measurement<A>` in `(extension in Foundation):….FormatStyle`.
  if (node.kind === "Extension") return outerArguments(node.children[1]!);
  const context = node.children[0];
  if (context === undefined || context.kind === "Module") return [];
  return outerArguments(context);
}

function outerArguments(context: TreeNode): SwiftType[] {
  if (context.kind.startsWith("BoundGeneric")) {
    return [
      ...contextArguments(context.children[0]!),
      ...context.children[1]!.children.map(typeFromTree),
    ];
  }
  if (context.kind === "Type") return outerArguments(context.children[0]!);
  return NOMINAL.has(context.kind) || context.kind === "Extension" ? contextArguments(context) : [];
}

export function requirementFromTree(node: TreeNode): Requirement | null {
  switch (node.kind) {
    case "DependentGenericConformanceRequirement":
      if (node.children[1]!.children[0]?.kind !== "Protocol") {
        return {
          k: "superclass",
          type: typeFromTree(node.children[0]!),
          to: typeFromTree(node.children[1]!),
        };
      }
      return {
        k: "conforms",
        type: typeFromTree(node.children[0]!),
        protocol: nominalName(node.children[1]!),
      };
    case "DependentGenericSameTypeRequirement":
      return {
        k: "same",
        type: typeFromTree(node.children[0]!),
        to: typeFromTree(node.children[1]!),
      };
    case "DependentGenericLayoutRequirement":
      return { k: "layout", type: typeFromTree(node.children[0]!) };
    case "DependentGenericParamCount":
    case "DependentGenericInverseConformanceRequirement":
      return null;
    default:
      throw new UnsupportedType(node.kind);
  }
}

// ── Comparing ───────────────────────────────────────────────────

/** A type as text that is the same however it was read. Modules are left
 *  out: an interface names the module that declares a type today, a symbol the
 *  one it was first declared in, and an imported type has only `__C`. */
export function typeKey(
  type: SwiftType,
  resolveAlias: (name: string) => SwiftType | null = () => null,
): string {
  const key = (t: SwiftType): string => {
    switch (t.k) {
      case "nominal": {
        const alias = resolveAlias(t.name);
        if (alias) return key(alias);
        if (t.variadic) return `${key(t.args![0]!)}...`;
        const name = t.name.slice(t.name.indexOf(".") + 1);
        return t.args ? `${name}<${t.args.map(key).join(",")}>` : name;
      }
      case "param":
        return `T${t.depth}_${t.index}`;
      case "member":
        return `${key(t.base)}.${t.name}`;
      case "function":
        return `(${t.params.map(key).join(",")})${t.async ? "async" : ""}${t.throws ? "throws" : ""}${t.thrown ? `(${key(t.thrown)})` : ""}->${key(t.result)}`;
      case "tuple":
        return `(${t.elements.map(key).join(",")})`;
      case "metatype":
        return `${key(t.of)}.Type`;
      case "existential": {
        const names = t.protocols.map((p) => {
          const alias = resolveAlias(p);
          return alias?.k === "nominal" ? alias.name : p;
        });
        return `any ${[...(t.superclass ? [key(t.superclass)] : []), ...names.map((p) => p.slice(p.indexOf(".") + 1)).sort()].join("&")}`;
      }
      case "inout":
        return `inout ${key(t.of)}`;
      case "opaque":
        return "some";
      case "self":
        return "Self";
    }
  };
  return key(type);
}
