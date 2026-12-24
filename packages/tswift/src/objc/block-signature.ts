/**
 * What a block parameter's signature is. In this order:
 *
 *   1. The SDK's declaration of the method.
 *   2. Complete runtime type encoding.
 *   3. Explicit caller-provided descriptor.
 *   4. Structured unsupported result.
 *
 * Level 1 is generated from the SDK's headers (`declarations.ts`), so programs
 * need no SDK. Level 2 is implemented because Clang CAN emit the extended
 * `@?<…>` form, not because Apple's frameworks have it: of 197 methods on
 * Foundation/AppKit classes whose runtime encoding contains `@?`, none carry
 * the extended body.
 */

import { dlopen, FFIType, toArrayBuffer, type Pointer } from "bun:ffi";
import type * as Generated from "../../generated/objc/_blocks";
import type { BlockTypes } from "./declarations";
import { parseEncoding, RESULT, type StructLayout } from "./encoding";

/** How C passes a value: what an encoded type says of it. */
export type CTypeInfo =
  | { kind: "void" }
  | { kind: "object" }
  | { kind: "class" }
  | { kind: "selector" }
  | { kind: "bool" }
  | { kind: "cstring" }
  | { kind: "pointer" }
  | { kind: "int"; bits: 8 | 16 | 32 | 64; signed: boolean }
  | { kind: "float"; bits: 32 | 64 }
  | { kind: "struct"; layout: StructLayout }
  | { kind: "block"; returns: CTypeInfo; params: CTypeInfo[] }
  /** One Objective-C has no encoding for, such as a vector. */
  | { kind: "unknown"; encoding: string };

export interface BlockSignature {
  readonly returns: CTypeInfo;
  readonly params: readonly CTypeInfo[];
}

export type BlockSignatureSource = "sdk-declaration" | "runtime-encoding" | "caller-descriptor";

export type BlockUnsupportedReason =
  /** Nothing — header, encoding or caller — states the signature. */
  | "no-signature-available"
  /** A signature was recovered, but one of its types has no callable ABI class. */
  | "unrepresentable-type"
  /** Several classes declare this selector with different signatures, and the receiver's ancestry does not say which applies. */
  | "ambiguous-declaration";

export type BlockResolution =
  | {
      readonly kind: "resolved";
      readonly source: BlockSignatureSource;
      readonly signature: BlockSignature;
    }
  | {
      readonly kind: "unsupported";
      readonly reason: BlockUnsupportedReason;
      readonly detail: string;
      readonly owner: string;
      readonly selector: string;
      readonly classMethod: boolean;
      readonly paramIndex: number;
    };

export interface BlockResolutionRequest {
  readonly owner: string;
  readonly selector: string;
  readonly classMethod: boolean;
  /** Index among the method's own parameters — `self` and `_cmd` are not
   *  counted — or `RESULT`. */
  readonly paramIndex: number;
  /** The method's runtime type encoding, when the caller has it. */
  readonly encoding?: string;
  /** An explicit signature from the caller, used only when levels 1 and 2 are silent. */
  readonly descriptor?: BlockSignature;
}

// ── Precedence ────────────────────────────────────────────────────────────

export function resolveBlockSignature(req: BlockResolutionRequest): BlockResolution {
  const { owner, selector, classMethod, paramIndex } = req;
  const fail = (reason: BlockUnsupportedReason, detail: string): BlockResolution => ({
    kind: "unsupported",
    reason,
    detail,
    owner,
    selector,
    classMethod,
    paramIndex,
  });
  const check = (signature: BlockSignature, source: BlockSignatureSource): BlockResolution =>
    checkSignature(signature, source, fail);

  // Level 1 — the SDK's declaration.
  const found = lookupDeclaration(owner, `${classMethod ? "+" : "-"}${selector}`, paramIndex);
  if (found.kind === "ambiguous") {
    return fail(
      "ambiguous-declaration",
      `${selector} is declared with different signatures by ${found.owners.join(", ")}, and the ObjC runtime does not ` +
        `know a class named '${owner}' whose ancestry would pick one`,
    );
  }
  if (found.kind === "found")
    return check(parseExtendedBlockEncoding(found.encoding)!, "sdk-declaration");

  // Level 2 — a complete runtime type encoding.
  if (req.encoding !== undefined) {
    const inner = extendedBlockEncoding(req.encoding, paramIndex);
    if (inner !== undefined) {
      const sig = parseExtendedBlockEncoding(inner);
      if (sig) return check(sig, "runtime-encoding");
    }
  }

  // Level 3 — an explicit caller descriptor.
  if (req.descriptor) return check(req.descriptor, "caller-descriptor");

  // Level 4 — a structured unsupported result.
  return fail(
    "no-signature-available",
    `no SDK declaration of a block for ${classMethod ? "+" : "-"}[${owner} ${selector}], the runtime encoding omits the block's ` +
      `signature, and no descriptor was supplied for parameter ${paramIndex}`,
  );
}

function checkSignature(
  signature: BlockSignature,
  source: BlockSignatureSource,
  fail: (reason: BlockUnsupportedReason, detail: string) => BlockResolution,
): BlockResolution {
  const offender = unrepresentable(signature);
  if (offender) {
    return fail(
      "unrepresentable-type",
      `the ${source} gives a signature whose ${offender.where} has no callable ABI class: ${offender.what}`,
    );
  }
  return { kind: "resolved", source, signature };
}

/**
 * A type is unrepresentable here when nothing says how C passes it: a vector,
 * or a struct with a union, an array or a bit-field in it.
 */
function unrepresentable(sig: BlockSignature): { where: string; what: string } | undefined {
  const describe = (t: CTypeInfo): string | undefined => {
    if (t.kind === "unknown") return `'${t.encoding}' (a type with no encoding)`;
    if (t.kind === "struct" && t.layout.approximate)
      return `'struct ${t.layout.name}' (its encoding does not say where all of it is)`;
    if (t.kind === "block") {
      const inner =
        describe(t.returns) ??
        t.params
          .map(describe)
          .find((d) => d !== undefined);
      return inner === undefined ? undefined : `nested block: ${inner}`;
    }
    return undefined;
  };
  const r = describe(sig.returns);
  if (r) return { where: "return type", what: r };
  for (let i = 0; i < sig.params.length; i++) {
    const d = describe(sig.params[i]!);
    if (d) return { where: `parameter ${i}`, what: d };
  }
  return undefined;
}

/** Human-readable form of an unsupported result, for error messages and reports. */
export function describeBlockResolution(r: BlockResolution): string {
  if (r.kind === "resolved") {
    const args = r.signature.params
      .map((p) => p.kind)
      .join(", ");
    return `block (${args}) -> ${r.signature.returns.kind} [${r.source}]`;
  }
  return (
    `unsupported block at parameter ${r.paramIndex} of ` +
    `${r.classMethod ? "+" : "-"}[${r.owner} ${r.selector}]: ${r.reason} — ${r.detail}`
  );
}

type Lookup =
  | { readonly kind: "found"; readonly encoding: string }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous"; readonly owners: readonly string[] };

let declared: BlockTypes | null = null;
let declarers: Map<string, string[]> | null = null;

/** The blocks that methods the SDK declares take and give. */
function sdkBlocks(): BlockTypes {
  // More than a megabyte that most programs never ask for.
  return (declared ??= JSON.parse(
    (require("../../generated/objc/_blocks") as typeof Generated).blocks,
  ) as BlockTypes);
}

/**
 * Find the declaration that applies to a RECEIVER, not merely one that shares
 * the selector's name.
 *
 * `enumerateObjectsUsingBlock:` is declared by both NSArray (three block
 * parameters) and NSSet (two). NSMutableSet declares neither and inherits from
 * NSSet, so taking whichever declarer happened to be indexed first builds a
 * four-argument callback for a three-register call. The receiver's own
 * superclass chain and adopted protocols decide instead.
 *
 * When the runtime does not know the class — a name from a framework that is
 * not loaded — every declarer must agree, or the result is ambiguous. That is
 * the honest level-4 outcome rather than a coin flip.
 */
function lookupDeclaration(owner: string, selector: string, paramIndex: number): Lookup {
  const blocks = sdkBlocks();
  for (const name of [owner, ...ancestry(owner)]) {
    const encoding = blocks[name]?.[selector]?.[paramIndex];
    if (encoding !== undefined) return { kind: "found", encoding };
  }
  if (!declarers) {
    declarers = new Map();
    for (const [name, methods] of Object.entries(blocks)) {
      for (const s of Object.keys(methods)) declarers.set(s, [...(declarers.get(s) ?? []), name]);
    }
  }
  const owners = (declarers.get(selector) ?? []).filter(
    (o) => blocks[o]![selector]![paramIndex] !== undefined,
  );
  const [encoding, ...others] = new Set(owners.map((o) => blocks[o]![selector]![paramIndex]!));
  if (encoding === undefined) return { kind: "none" };
  return others.length === 0
    ? { kind: "found", encoding }
    : { kind: "ambiguous", owners: owners.sort() };
}

// ── Receiver ancestry, from the live ObjC runtime ─────────────────────────

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  class_getSuperclass: { args: [FFIType.u64], returns: FFIType.u64 },
  class_copyProtocolList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
  protocol_getName: { args: [FFIType.u64], returns: FFIType.cstring },
  protocol_copyProtocolList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
});

const ancestryCache = new Map<string, string[]>();

/** Superclasses nearest-first, then adopted protocols and the protocols those refine. */
function ancestry(owner: string): readonly string[] {
  const hit = ancestryCache.get(owner);
  if (hit) return hit;

  const out: string[] = [];
  const protocols: string[] = [];
  const seenProtocols = new Set<string>();

  const collectProtocols = (list: bigint, count: number): void => {
    if (list === 0n || count === 0) return;
    const ps = new BigUint64Array(toArrayBuffer(Number(list) as Pointer, 0, count * 8));
    for (let i = 0; i < count; i++) {
      const p = ps[i]!;
      if (p === 0n) continue;
      const name = libobjc.symbols.protocol_getName(p) as unknown as string | null;
      if (!name || seenProtocols.has(name)) continue;
      seenProtocols.add(name);
      protocols.push(name);
      const n = new Uint32Array(1);
      collectProtocols(libobjc.symbols.protocol_copyProtocolList(p, n) as bigint, n[0]!);
    }
  };

  let cls = libobjc.symbols.objc_getClass(Buffer.from(`${owner}\0`)) as bigint;
  while (cls !== 0n) {
    const n = new Uint32Array(1);
    collectProtocols(libobjc.symbols.class_copyProtocolList(cls, n) as bigint, n[0]!);
    cls = libobjc.symbols.class_getSuperclass(cls) as bigint;
    if (cls === 0n) break;
    // Declarations are keyed by name.
    const nameOf = superclassName(cls);
    if (nameOf) out.push(nameOf);
  }
  out.push(...protocols);
  ancestryCache.set(owner, out);
  return out;
}

const libobjcNames = dlopen("/usr/lib/libobjc.A.dylib", {
  class_getName: { args: [FFIType.u64], returns: FFIType.cstring },
});

function superclassName(cls: bigint): string | undefined {
  const n = libobjcNames.symbols.class_getName(cls) as unknown as string | null;
  return n ?? undefined;
}

// ── Runtime encoding (level 2) ────────────────────────────────────────────

// Method encodings are `<ret><size>(<arg><offset>)*` with `self` and `_cmd`
// occupying the first two argument slots.
const tokenAt = (paramIndex: number): number => (paramIndex === RESULT ? 0 : 3 + paramIndex);

/**
 * Extract the `<…>` body of the block encoding at `paramIndex`, or undefined
 * when the encoding does not carry one.
 */
export function extendedBlockEncoding(encoding: string, paramIndex: number): string | undefined {
  const tok = splitEncodingTokens(encoding)[tokenAt(paramIndex)];
  if (tok === undefined) return undefined;
  if (!tok.startsWith("@?<") || !tok.endsWith(">")) return undefined;
  return tok.slice(3, -1);
}

/** A method's encoding with what its blocks take and give, as Clang writes it
 *  where it writes all of it: `@?<v@?q>` for `@?`. `blockAt` says what is
 *  between the brackets, or null to leave a block as it is. */
export function withBlockTypes(
  encoding: string,
  blockAt: (paramIndex: number) => string | null,
): string {
  let out = "";
  let token = 0;
  for (let pos = 0; pos < encoding.length;) {
    const end = isDigit(encoding[pos]!)
      ? pos + 1
      : Math.max(pos + 1, skipOneEncodedType(encoding, pos));
    const text = encoding.slice(pos, end);
    if (!isDigit(text[0]!)) {
      const inner = text.endsWith("@?") ? blockAt(token === 0 ? RESULT : token - tokenAt(0)) : null;
      token++;
      out += inner === null ? text : `${text}<${inner}>`;
    } else out += text;
    pos = end;
  }
  return out;
}

const isDigit = (c: string): boolean => c >= "0" && c <= "9";

/** Split a method encoding into type tokens, dropping the size/offset digits. */
function splitEncodingTokens(encoding: string): string[] {
  const out: string[] = [];
  let pos = 0;
  while (pos < encoding.length) {
    while (pos < encoding.length && isDigit(encoding[pos]!)) pos++;
    if (pos >= encoding.length) break;
    const start = pos;
    pos = skipOneEncodedType(encoding, pos);
    if (pos === start) {
      pos++;
      continue;
    }
    out.push(encoding.slice(start, pos));
  }
  return out;
}

/** Advance past exactly one encoded type, returning the new position. */
function skipOneEncodedType(enc: string, start: number): number {
  let pos = start;
  // Leading method-argument qualifiers (`r` const, `n` in, `o` out, …).
  while (
    pos < enc.length &&
    "rnNoObRV".includes(enc[pos]!) &&
    pos + 1 < enc.length &&
    !"0123456789".includes(enc[pos + 1]!)
  ) {
    // `r` is also not a type on its own; only treat it as a qualifier when a
    // type follows.
    const next = enc[pos + 1]!;
    if ("@#:cCsSiIlLqQfdBv*^{[(?".includes(next)) pos++;
    else break;
  }
  const ch = enc[pos];
  if (ch === undefined) return pos;
  pos++;
  switch (ch) {
    case "@":
      if (enc[pos] === "?") {
        pos++;
        if (enc[pos] === "<") pos = skipBalanced(enc, pos, "<", ">");
      } else if (enc[pos] === '"') {
        pos++;
        while (pos < enc.length && enc[pos] !== '"') pos++;
        if (pos < enc.length) pos++;
      }
      return pos;
    case "^":
      return skipOneEncodedType(enc, pos);
    case "{":
      return skipBalanced(enc, pos - 1, "{", "}");
    case "(":
      return skipBalanced(enc, pos - 1, "(", ")");
    case "[":
      return skipBalanced(enc, pos - 1, "[", "]");
    default:
      return pos;
  }
}

function skipBalanced(enc: string, open: number, o: string, c: string): number {
  let depth = 0;
  let pos = open;
  while (pos < enc.length) {
    if (enc[pos] === o) depth++;
    else if (enc[pos] === c && --depth === 0) return pos + 1;
    pos++;
  }
  return enc.length;
}

/**
 * Parse an extended block encoding body: `<ret><block-self><args…>`.
 * The first argument is always the block itself and is not a user parameter.
 */
export function parseExtendedBlockEncoding(inner: string): BlockSignature | undefined {
  const tokens = splitEncodingTokens(inner);
  if (tokens.length < 2) return undefined;
  return {
    returns: encodedTypeToCType(tokens[0]!),
    params: tokens
      .slice(2)
      .map(encodedTypeToCType),
  };
}

function encodedTypeToCType(tok: string): CTypeInfo {
  let at = 0;
  while (at < tok.length - 1 && "rnNoObRV".includes(tok[at]!)) at++;
  const t = tok.slice(at);
  switch (t[0]) {
    case "v":
      return { kind: "void" };
    case "B":
      return { kind: "bool" };
    case "c":
      return { kind: "int", bits: 8, signed: true };
    case "C":
      return { kind: "int", bits: 8, signed: false };
    case "s":
      return { kind: "int", bits: 16, signed: true };
    case "S":
      return { kind: "int", bits: 16, signed: false };
    case "i":
    case "l":
      return { kind: "int", bits: 32, signed: true };
    case "I":
    case "L":
      return { kind: "int", bits: 32, signed: false };
    case "q":
      return { kind: "int", bits: 64, signed: true };
    case "Q":
      return { kind: "int", bits: 64, signed: false };
    case "f":
      return { kind: "float", bits: 32 };
    case "d":
      return { kind: "float", bits: 64 };
    // Only `const char *` is text (`encoding.ts`).
    case "*":
      return {
        kind: tok
          .slice(0, at)
          .includes("r")
          ? "cstring"
          : "pointer",
      };
    case "#":
      return { kind: "class" };
    case ":":
      return { kind: "selector" };
    case "^":
    case "[":
      return { kind: "pointer" };
    case "@":
      if (t[1] === "?") {
        const body =
          t.startsWith("@?<") && t.endsWith(">")
            ? parseExtendedBlockEncoding(t.slice(3, -1))
            : undefined;
        return body
          ? { kind: "block", returns: body.returns, params: [...body.params] }
          : { kind: "pointer" };
      }
      return { kind: "object" };
    case "{": {
      // One with nothing in it is a vector, or a type the header only names.
      const layout = parseEncoding(t).structReturn;
      return layout ? { kind: "struct", layout } : { kind: "unknown", encoding: t };
    }
    default:
      return { kind: "unknown", encoding: t };
  }
}
