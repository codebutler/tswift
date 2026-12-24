/**
 * Objective-C blocks out of TypeScript functions (`callback.ts` makes them).
 *
 * A block's type is not in what the runtime says of a method, so it is
 * RECOVERED (`block-signature.ts`) or given, never assumed.
 */
import {
  describeBlockResolution,
  extendedBlockEncoding,
  parseExtendedBlockEncoding,
  resolveBlockSignature,
  type BlockSignature,
  type BlockSignatureSource,
  type CTypeInfo,
} from "./block-signature";
import {
  blockFunction,
  createCallbackBlock,
  releaseBlock,
  type Callback,
  type CallbackType,
  type PassedType,
} from "./callback";
import { RESULT } from "./encoding";

export interface TypedBlock {
  readonly ptr: bigint;
  readonly signature: BlockSignature;
  readonly source: BlockSignatureSource;
  /** Give up the reference that making it gave. Whoever copied the block still
   *  has it, and the function with it. */
  destroy(): void;
}

function typeOf(t: CTypeInfo): PassedType {
  switch (t.kind) {
    case "int":
      return `${t.signed ? "" : "u"}int${t.bits}`;
    case "float":
      return t.bits === 32 ? "float" : "double";
    case "struct":
      return t.layout;
    case "unknown":
      throw new Error(`'${t.encoding}' in a block signature says nothing of how C passes it`);
    case "block":
      return { block: callbackType(t) };
    default:
      return t.kind;
  }
}

const callbackType = ({ params, returns }: BlockSignature): CallbackType => ({
  args: params.map(typeOf),
  result: typeOf(returns),
});

/** The type of a method's block, if its encoding has it: `@?<v@?q>`. */
export function encodedBlock(encoding: string, paramIndex: number): PassedType {
  const inner = extendedBlockEncoding(encoding, paramIndex);
  const signature = inner === undefined ? undefined : parseExtendedBlockEncoding(inner);
  return signature === undefined ? "block" : { block: callbackType(signature) };
}

/** What a method gives that gives a block: a function, or its address if
 *  nothing says what it takes. */
export function blockOfMethod(
  method: Omit<MethodBlockRequest, "paramIndex" | "descriptor"> & { readonly classMethod: boolean },
  address: bigint,
  owned: boolean,
): Callback | bigint | null {
  const resolution = resolveBlockSignature({ ...method, paramIndex: RESULT });
  return resolution.kind === "resolved"
    ? blockFunction(callbackType(resolution.signature), address, owned)
    : address;
}

/** The type of a block that a method takes or gives, or `block` if nothing
 *  says: then TypeScript has its address. */
export function methodBlock(
  method: Omit<MethodBlockRequest, "descriptor"> & {
    readonly classMethod: boolean;
    readonly paramIndex: number;
  },
): PassedType {
  const resolution = resolveBlockSignature(method);
  return resolution.kind === "resolved" ? { block: callbackType(resolution.signature) } : "block";
}

/** A `void (^)(void)`. */
export function createBlock(fn: () => void): { ptr: bigint; destroy: () => void } {
  return createTypedBlock({ returns: { kind: "void" }, params: [] }, () => {
    fn();
  });
}

/** A block of a given type. */
export function createTypedBlock(
  signature: BlockSignature,
  fn: Callback,
  source: BlockSignatureSource = "caller-descriptor",
): TypedBlock {
  const block = createCallbackBlock(callbackType(signature), fn);
  let destroyed = false;
  return {
    ptr: block,
    signature,
    source,
    destroy() {
      if (!destroyed) releaseBlock(block);
      destroyed = true;
    },
  };
}

export interface MethodBlockRequest {
  readonly owner: string;
  readonly selector: string;
  readonly classMethod?: boolean;
  /** Index among the method's own parameters; `self` and `_cmd` are not counted. */
  readonly paramIndex?: number;
  readonly encoding?: string;
  readonly descriptor?: BlockSignature;
}

/**
 * Build the block a specific method expects, resolving its signature as
 * `block-signature.ts` does.
 *
 * Throws with the structured unsupported result's own description when no level
 * produces a signature — the caller learns WHICH level was missing, rather than
 * receiving a block built on a guess.
 */
export function createBlockForMethod(req: MethodBlockRequest, fn: Callback): TypedBlock {
  const resolution = resolveBlockSignature({
    owner: req.owner,
    selector: req.selector,
    classMethod: req.classMethod ?? false,
    paramIndex: req.paramIndex ?? 0,
    encoding: req.encoding,
    descriptor: req.descriptor,
  });
  if (resolution.kind === "unsupported") throw new Error(describeBlockResolution(resolution));
  return createTypedBlock(resolution.signature, fn, resolution.source);
}
