/**
 * TypeScript functions behind Swift `(…) -> Void` closures.
 *
 * All of them share one native entry point (`trampoline/action_callback.c`)
 * and one pair of `JSCallback`s: bun keeps about 16 KB per `JSCallback` even
 * once closed, and a `body` makes its buttons anew every time it runs. A
 * closure's context carries the id of its function here, and the function
 * stays registered until Swift has destroyed that context.
 */
import { entered } from "./entry";
import { nativeLibrary } from "../native-library";
import { dlopen, FFIType, JSCallback, type Pointer } from "bun:ffi";
import { callbackContextPayload, releaseCallbackContext } from "./callback-context";
import { createReleasingCallbackContext } from "./callback-release";
import { swiftScalarToFFIType } from "./closure-arg-types";
import { DlsymHelper } from "./dlsym-helper";
import { nativeWord, nativeWords } from "./native-bytes";

export type Action = (...args: never[]) => void;
type Argument = bigint | number | boolean;
type Read = (registers: readonly bigint[]) => Argument;

const INTEGER_REGISTERS = 6;
const FLOAT_REGISTERS = 8;

const actions = new Map<bigint, (registers: readonly bigint[]) => void>();
let entry: bigint | null = null;

/** How many functions Swift can still call. */
export function liveActionCount(): number {
  return actions.size;
}

const scratch = new DataView(new ArrayBuffer(8));

/** The value of a register's bits, read as the argument's type. */
function reader(type: FFIType): (bits: bigint) => Argument {
  const via =
    (read: () => Argument) =>
    (bits: bigint): Argument => {
      scratch.setBigUint64(0, bits, true);
      return read();
    };
  switch (type) {
    case FFIType.bool:
      return via(() => (scratch.getUint8(0) & 1) === 1);
    case FFIType.u8:
      return via(() => scratch.getUint8(0));
    case FFIType.i8:
      return via(() => scratch.getInt8(0));
    case FFIType.u16:
      return via(() => scratch.getUint16(0, true));
    case FFIType.i16:
      return via(() => scratch.getInt16(0, true));
    case FFIType.u32:
      return via(() => scratch.getUint32(0, true));
    case FFIType.i32:
      return via(() => scratch.getInt32(0, true));
    case FFIType.u64:
      return (bits) => bits;
    case FFIType.i64:
      return (bits) => BigInt.asIntN(64, bits);
    case FFIType.f32:
      return via(() => scratch.getFloat32(0, true));
    case FFIType.f64:
      return via(() => scratch.getFloat64(0, true));
    default:
      throw new Error(`action: no reader for FFI type ${type}`);
  }
}

/** Where Swift puts each argument: integers and floats count separately. */
function readers(types: readonly string[]): Read[] {
  let integers = 0;
  let floats = 0;
  return types.map((type) => {
    const ffi = swiftScalarToFFIType(type);
    if (ffi === null) {
      throw new Error(
        `action: a closure taking '${type}' cannot be written in TypeScript yet; ` +
          "use `createSwiftClosure`",
      );
    }
    const isFloat = ffi === FFIType.f32 || ffi === FFIType.f64;
    const register = isFloat ? INTEGER_REGISTERS + floats++ : integers++;
    if (integers > INTEGER_REGISTERS || floats > FLOAT_REGISTERS) {
      throw new Error(
        `action: too many arguments for the argument registers: (${types.join(", ")})`,
      );
    }
    const read = reader(ffi);
    return (registers) => read(registers[register]!);
  });
}

function dispatch(context: bigint, deferred: bigint, ...registers: bigint[]): void {
  entered();
  try {
    actions.get(nativeWord(callbackContextPayload(context)))?.(registers);
  } catch (e) {
    // Swift has no way to receive this, and unwinding into it would crash.
    console.error("[tswift] an action threw:", e);
  } finally {
    if (deferred !== 0n) releaseCallbackContext(context);
  }
}

function pointer(callback: JSCallback): Pointer {
  if (callback.ptr === null) throw new Error("action: JSCallback allocation failed");
  return callback.ptr;
}

/** Address of the function Swift calls, for any action. */
function entryPoint(): bigint {
  if (entry === null) {
    const path = nativeLibrary("libtrampoline.dylib");
    const args = Array<FFIType>(2 + INTEGER_REGISTERS + FLOAT_REGISTERS).fill(FFIType.u64);
    const lib = dlopen(path, {
      bs_action_set_dispatch: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    });
    // The native side keeps both for the life of the process.
    lib.symbols.bs_action_set_dispatch(
      pointer(new JSCallback(dispatch, { args, returns: FFIType.void })),
      pointer(new JSCallback(dispatch, { args, returns: FFIType.void, threadsafe: true })),
    );
    process.on("exit", () => lib.symbols.bs_action_set_dispatch(null, null));
    const dl = new DlsymHelper();
    entry = dl.resolveOrThrow(dl.open(path), "bs_action_invoke");
  }
  return entry;
}

/**
 * The function and context words of a Swift closure that runs `action`. The
 * context is a +1 reference that belongs to the caller.
 */
export function createAction(
  types: readonly string[],
  action: Action,
): { func: bigint; context: bigint } {
  const reads = readers(types);
  const func = entryPoint();
  const context = createReleasingCallbackContext(() => {
    actions.delete(context.id);
  });
  actions.set(context.id, (registers) => {
    (action as (...args: Argument[]) => void)(...reads.map((read) => read(registers)));
  });
  nativeWords(callbackContextPayload(context.ptr), 1)[0] = context.id;
  return { func, context: context.ptr };
}
