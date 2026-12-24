/** Swift values that TypeScript holds. */
import type { SwiftRuntime } from "./runtime";
import { nativeBytes, nativeWord } from "./runtime/native-bytes";
import { swiftTypeName } from "./runtime/type-name";
import { VWT } from "./runtime/vwt";

export interface SwiftValueOptions {
  /** The memory, and what is in it, is someone else's: neither is let go of. */
  readonly unmanaged?: boolean;
}

/** What the finalizer needs of a value. */
interface Owned {
  readonly address: bigint;
  readonly metadata: bigint;
  readonly rt: SwiftRuntime;
}

/** Finalizers also run while the process ends, when Swift may be half gone. */
let ended = false;
process.on("exit", () => {
  ended = true;
});

function release({ address, metadata, rt }: Owned): void {
  VWT.of(metadata)
    .destroy(address, metadata);
  rt.dealloc(address);
}

const abandoned = new FinalizationRegistry((owned: Owned) => {
  if (!ended) release(owned);
});

/**
 * A Swift value of any type, in memory of its own from `rt.alloc`. It owns the
 * value, and destroys it when it is itself collected, or before by `destroy`.
 */
export class SwiftValue {
  readonly #address: bigint;
  readonly #rt: SwiftRuntime;
  readonly #owned: boolean;
  #destroyed = false;

  constructor(
    address: bigint,
    readonly metadata: bigint,
    rt: SwiftRuntime,
    options: SwiftValueOptions = {},
  ) {
    this.#address = address;
    this.#rt = rt;
    this.#owned = options.unmanaged !== true;
    if (this.#owned) abandoned.register(this, { address, metadata, rt }, this);
  }

  /** Where the value is. Throws once there is none. */
  get ptr(): bigint {
    if (this.#destroyed) throw new Error("SwiftValue already destroyed");
    return this.#address;
  }

  get isDestroyed(): boolean {
    return this.#destroyed;
  }

  get size(): number {
    return VWT.of(this.metadata).size;
  }

  /** What Swift calls its type. */
  get typeName(): string {
    return swiftTypeName(this.#rt, this.metadata);
  }

  /** Its memory, in place. */
  get bytes(): Uint8Array {
    return nativeBytes(this.ptr, this.size);
  }

  /** The object it is a reference to, for a value of a class. */
  get object(): bigint {
    return nativeWord(this.ptr);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#forget();
    if (this.#owned) release({ address: this.#address, metadata: this.metadata, rt: this.#rt });
  }

  /** Move the value to `address`, whose owner has it from then on. */
  moveTo(address: bigint): void {
    VWT.of(this.metadata)
      .initializeWithTake(address, this.ptr, this.metadata);
    this.#forget();
    if (this.#owned) this.#rt.dealloc(this.#address);
  }

  copy(): SwiftValue {
    return SwiftValue.copying(this.ptr, this.metadata, this.#rt);
  }

  /** A copy of a value something else owns. */
  static copying(address: bigint, metadata: bigint, rt: SwiftRuntime): SwiftValue {
    return SwiftValue.initialized(metadata, rt, (to, vwt) =>
      vwt.initializeWithCopy(to, address, metadata),
    );
  }

  /** A value of a type that `initialize` puts at the address it is given. */
  static initialized(
    metadata: bigint,
    rt: SwiftRuntime,
    initialize: (address: bigint, vwt: VWT) => void,
  ): SwiftValue {
    const vwt = VWT.of(metadata);
    const address = rt.alloc(Math.max(vwt.stride, 1), vwt.alignment);
    try {
      initialize(address, vwt);
    } catch (e) {
      rt.dealloc(address);
      throw e;
    }
    return new SwiftValue(address, metadata, rt);
  }

  #forget(): void {
    this.#destroyed = true;
    abandoned.unregister(this);
  }
}

/** Anything that stands for a Swift value: what generated types make, and
 *  views written in TypeScript. */
export interface SwiftValueHolder {
  readonly _swiftValue: SwiftValue | null;
}

export function isSwiftValueHolder(x: unknown): x is SwiftValueHolder {
  // A function too: a property that can also be called, `Style.glass`. The
  // property is asked for and not looked up with `in`, which a proxy answers
  // from its target.
  return (
    ((typeof x === "object" && x !== null) || typeof x === "function") &&
    Reflect.get(x, "_swiftValue") !== undefined
  );
}

export function toSwiftValue(x: SwiftValue | SwiftValueHolder): SwiftValue {
  const value = x instanceof SwiftValue ? x : isSwiftValueHolder(x) ? x._swiftValue : null;
  if (value === null)
    throw new TypeError(`Expected a Swift value, not ${x === null ? "null" : typeof x}`);
  return value;
}
