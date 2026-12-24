/** Errors crossing between Swift and TypeScript. */
import { objc } from "../objc";
import { DlsymHelper } from "./dlsym-helper";
import type { SwiftValue } from "../value";
import { CFunction, FFIType, type Pointer } from "bun:ffi";

let bridge: ((error: bigint) => bigint) | null = null;

/** The `NSError` a Swift error is, once its domain has been filled in
 *  (`_swift_stdlib_bridgeErrorToNSError`, stdlib/public/runtime/ErrorObject.mm:485). */
function nsError(error: bigint): bigint {
  if (!bridge) {
    const dl = new DlsymHelper();
    const address = dl.resolveOrThrow(
      dl.openFramework("Swift"),
      "_swift_stdlib_bridgeErrorToNSError",
    );
    const call = CFunction({
      ptr: Number(address) as Pointer,
      args: [FFIType.u64],
      returns: FFIType.u64,
    });
    bridge = (e) => call(e) as bigint;
  }
  return bridge(error);
}

/** A Swift error, thrown by a call. */
export class SwiftError extends Error {
  /** The `any Error`. */
  readonly #held: SwiftValue;
  readonly #open: () => unknown;
  #error: { readonly value: unknown } | null = null;

  /** `open` gives TypeScript what `held` holds. */
  constructor(message: string, held: SwiftValue, open: () => unknown) {
    const said = objc.readNSString(objc.msg0(nsError(held.object), "localizedDescription"));
    super(`${message}: ${said}`);
    this.name = "SwiftError";
    this.#held = held;
    this.#open = open;
  }

  get swiftErrorPtr(): bigint {
    return this.#held.object;
  }

  /** What Swift threw: `e.error instanceof KitchenError`, and then
   *  `caseOf(e.error)`. */
  get error(): unknown {
    return (this.#error ??= { value: this.#open() }).value;
  }
}

/** What Swift gets when TypeScript throws, +1. */
export function swiftErrorOf(thrown: unknown): bigint {
  const said = thrown instanceof Error ? thrown.message : String(thrown);
  const domain = thrown instanceof Error ? thrown.name : "Error";
  // An `NSError` is a Swift error as it stands (`_SwiftNSError`, ErrorObject.h).
  const error =
    thrown instanceof SwiftError
      ? thrown.swiftErrorPtr
      : objc.NSError.errorWithDomain_code_userInfo_(
          domain,
          1,
          objc.NSDictionary.dictionaryWithObject_forKey_(said, "NSLocalizedDescription"),
        )._ptr;
  objc.msg0(error, "retain");
  return error;
}
