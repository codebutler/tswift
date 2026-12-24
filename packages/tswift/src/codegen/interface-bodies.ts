/**
 * An interface whose functions have bodies, for the compiler to emit.
 *
 * A `.swiftinterface` declares a function without its body, so compiling one
 * says nothing about how the function is called. With any body at all the
 * compiler emits the function: its symbol, and the arguments its code takes.
 * The bodies here do nothing and are never run.
 *
 * Where each goes is the compiler's tree's answer. An interface has every
 * declaration, and every accessor, on a line of its own, so what has no body
 * ends where the line does that its last token is on.
 */
import {
  compileInterface,
  type DeclNode,
  type NodeRange,
  type ParameterNode,
  type SourceTree,
} from "./compiler-tree";
import { attribute } from "./declarations";
import { definedFunctions } from "./hidden-arguments";
import { demangleTrees } from "./symbol-catalog";
import { unwrapped } from "./swift-source";
import type { TreeNode } from "./swift-type";

/** A body for a function that returns anything. */
const NEVER = " { while true { } }";
/** One with a `return`, without which a result builder would make a value of
 *  what is in it (`TypeChecker::applyResultBuilderBodyTransform`,
 *  lib/Sema/BuilderTransform.cpp). */
const NEVER_BUILT = " { while true { }; return _bsAny() }";
const ANY =
  "\n@_unsafeNonescapableResult public func _bsAny<T>() -> T where T : ~Copyable, T : ~Escapable { while true { } }\n";
/** The compiler has to know what an opaque type is to describe it, unless it
 *  leaves out the function (`maybeEmitOpaqueTypeDecl`, lib/IRGen/GenStruct.cpp). */
const LEFT_OUT = "@available(macOS, unavailable) ";

interface Opaque {
  /** The properties and subscripts that are some type which conforms to a protocol. */
  readonly values: ReadonlySet<DeclNode>;
  /** The parameters, of functions that return one, that stand for several. */
  readonly packs: ReadonlySet<ParameterNode>;
}

function opaque(items: readonly DeclNode[]): Opaque {
  const values: DeclNode[] = [];
  const params: ParameterNode[] = [];
  const visit = (node: DeclNode): void => {
    if (node._kind === "var_decl" || node._kind === "subscript_decl") values.push(node);
    if (node.opaque_result_decl) params.push(...(node.params?.params ?? []));
    node.members?.forEach(visit);
  };
  items.forEach(visit);
  const isOpaque = (type: TreeNode): boolean =>
    type.kind === "OpaqueType" || type.children.some(isOpaque);
  const types = demangleTrees([...values, ...params].map((node) => node.interface_type!));
  return {
    values: new Set(values.filter((_, i) => isOpaque(types[i]!))),
    packs: new Set(
      params.filter((_, i) => unwrapped(types[values.length + i]!).kind === "PackExpansion"),
    ),
  };
}

export function withBodies({ items, source }: SourceTree): Buffer {
  const edits: { readonly at: number; readonly text: string }[] = [];
  const lineEnd = ({ end }: NodeRange): number => {
    const at = source.indexOf("\n", end);
    return at < 0 ? source.length : at;
  };
  const text = (from: number, to: number): string => source.toString("utf8", from, to);
  const { values, packs } = opaque(items);
  let copies = 0;

  const body = (node: DeclNode): string =>
    node._kind === "constructor_decl" ? NEVER : NEVER_BUILT;
  const modifiers = (node: DeclNode, self = node.implicit_self_decl): string =>
    [
      ...(attribute(node, "nonisolated_attr") ? ["nonisolated"] : []),
      ...(node.static ? ["static"] : []),
      ...(self?.inout ? ["mutating"] : []),
    ]
      .map((m) => `${m} `)
      .join("");

  /** The name at the start of `at`, which has backquotes when it is a word of
   *  the language. */
  const afterName = (at: string, node: DeclNode): string =>
    at.slice(node.name!.base_name.name!.length + (at.startsWith("`") ? 2 : 0));

  const func = (node: DeclNode): void => {
    if (!node.range || node.implicit || node.body || attribute(node, "extern_attr")) return;
    const end = lineEnd(node.range);
    if (!node.opaque_result_decl) {
      edits.push({ at: end, text: body(node) });
      return;
    }
    const name = `_bs${copies++}`;
    const passed = (node.params?.params ?? []).flatMap((p) =>
      p.variadic
        ? []
        : [
            `${p.apiName ? `${p.apiName}: ` : ""}${p.inout ? "&" : packs.has(p) ? "repeat each " : ""}${p.name?.base_name.name ?? "_"}${p.autoclosure ? "()" : ""}`,
          ],
    );
    const declared = text(node.range.start, end);
    const copy = `${LEFT_OUT}public ${modifiers(node)}func ${name}${afterName(declared.slice(declared.indexOf("func ") + "func ".length), node)}`;
    edits.push({ at: end, text: ` { return ${name}(${passed.join(", ")}) }\n${copy}` });
  };

  /** `pattern` is the whole of a property, whose own range is its name; of a
   *  subscript the two are the same. An accessor that initializes others has to do so, and nobody calls it. */
  const accessors = (node: DeclNode, pattern: NodeRange): void => {
    const own = (node.accessors ?? []).filter((a) => a.range && !a.implicit && !a.body && !a.init);
    const getter = own.find((a) => a.get);
    const copied = getter && values.has(node) ? `_bs${copies++}` : null;
    const isSubscript = node._kind === "subscript_decl";
    // A copy of a subscript has one more argument, as it has no name to differ in.
    const passed =
      isSubscript && copied !== null
        ? (getter?.params?.params ?? [])
            .map(
              (p, i) =>
                `, ${node.name!.args![i] ? `${node.name!.args![i]}: ` : ""}${p.name!.base_name.name!}`,
            )
            .join("")
        : "";
    const read = isSubscript ? `${node.static ? "Self" : "self"}[${copied}: 0${passed}]` : copied;
    for (const a of own)
      edits.push({
        at: lineEnd(a.range!),
        text: a === getter && copied !== null ? ` { return ${read} }` : a.get ? NEVER_BUILT : NEVER,
      });
    if (copied === null) return;
    const { start } = node.range!;
    // `body: some P {`, `subscript(i: Swift::Int) -> some P {`
    const declared = text(start, lineEnd({ start, end: start }) - 1);
    const keyword = declared.indexOf("subscript");
    const first = declared.indexOf("(", keyword) + 1;
    const copy = isSubscript
      ? `${declared.slice(keyword, first)}${copied} _: Swift::Int${passed && ", "}${declared.slice(first)}`
      : `var ${copied}${afterName(declared, node)}`;
    edits.push({
      at: lineEnd(pattern),
      text: `\n${LEFT_OUT}public ${modifiers(node)}${copy}{ get }`,
    });
  };

  const members = (nodes: readonly DeclNode[]): void => {
    let pattern: NodeRange | undefined;
    for (const node of nodes) {
      if (node._kind === "pattern_binding_decl") pattern = node.range;
      else if (node._kind === "func_decl" || node._kind === "constructor_decl") func(node);
      else if (node._kind === "var_decl" && node.range) accessors(node, pattern!);
      else if (node._kind === "subscript_decl") accessors(node, node.range!);
      else if (node._kind !== "protocol" && node.members) members(node.members);
    }
  };
  members(items);

  const out: (Buffer | string)[] = [];
  let done = 0;
  for (const e of edits.toSorted((a, b) => a.at - b.at)) {
    out.push(source.subarray(done, e.at), e.text);
    done = e.at;
  }
  return Buffer.concat(
    [...out, source.subarray(done), ANY].map((part) =>
      typeof part === "string" ? Buffer.from(part) : part,
    ),
  );
}

/** The type and arguments of the LLVM function for each symbol of an
 *  interface: `swiftcc void (ptr %0, ptr %T, ptr %T.Hashable)`. */
export async function compiledFunctions(
  path: string,
  tree: SourceTree,
): Promise<ReadonlyMap<string, string>> {
  return definedFunctions(await compileInterface(path, withBodies(tree)));
}
