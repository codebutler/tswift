/** How Swift reads and writes a value TypeScript holds. */
export interface ValueAccess {
  /** Put the value, as Swift has it, at an address that holds none. */
  initialize(address: bigint): void;
  /** Take the value at an address, which stays Swift's. */
  assign(address: bigint): void;
}

/**
 * A binding to a value SwiftUI itself keeps track of: Swift's `$value` for a
 * `@State`. Passing one on is not reading it, so whoever passes it does not
 * depend on the value; what uses the binding does.
 */
export abstract class HeldBinding<T> {
  abstract value: T;
  /** The value, without saying that it was read. */
  abstract readonly held: T;
  /** Write to `out` a `Binding` of `type` that SwiftUI knows the changes of.
   *  `first` is the address of what it holds now. */
  abstract project(access: ValueAccess, first: bigint, type: bigint, out: bigint): void;
}

/** What a binding holds, to pass the binding on and not to use the value. */
export function heldValue(binding: { readonly value: unknown }): unknown {
  return binding instanceof HeldBinding ? binding.held : binding.value;
}
