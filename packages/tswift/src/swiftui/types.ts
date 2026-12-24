/** Types the generated declarations in `generated/api/` are written with. */
import type { SwiftValueHolder } from "../value";

/** A model written in TypeScript, where Swift takes an `Observable`. */
export type { Observable as Model } from "./view";

/** Says which Swift types a value has. It exists only for the type checker:
 *  Swift types with the same members are different types. */
export declare const instance: unique symbol;
declare const made: unique symbol;

/** Says what Swift adds to a type of C's whose values are plain objects, for
 *  `asSwift(rect, CGRect)`. */
export declare const members: unique symbol;

/** Says what each case of an enum carries, for `caseOf`. */
export declare const cases: unique symbol;

/** A Swift value. */
export interface SwiftObject extends SwiftValueHolder {}

/** Says what a type's associated types are, by `Protocol.Name`, for the type
 *  checker too. */
export declare const holds: unique symbol;
export interface Holds<T> {
  readonly [holds]: T;
}

/** An associated type of a type: `Of<DragGesture, "SwiftUI.Gesture.Value">` is
 *  Swift's `DragGesture.Value`. JavaScript's arrays and strings are sequences. */
export type Of<T, K extends string, Otherwise = unknown> =
  T extends Holds<{ readonly [P in K]: infer V }>
    ? V
    : // Never compared with JavaScript's arrays, which have members of the same names.
      T extends { readonly [instance]: unknown }
      ? Otherwise
      : K extends "Swift.Sequence.Element"
        ? T extends readonly (infer E)[]
          ? Widened<E>
          : T extends string
            ? string
            : Otherwise
        : Otherwise;

/** What may be passed for a value of a type. */
export type Taken<V> =
  | V
  | (V extends { readonly [instance]: { readonly "Swift.Array": readonly [infer E] } }
      ? readonly E[]
      : never);

/** Any value of the type a literal has. Swift gives an `Int` as either. */
export type Widened<T> = T extends string
  ? string
  : T extends boolean
    ? boolean
    : T extends number
      ? number
      : T extends bigint
        ? number | bigint
        : T;

/** A type passed as a value, Swift's `Landmark.self`: a Swift type, a
 *  class written in TypeScript, or an Objective-C class. */
export type Metatype<T> =
  SwiftMetatype<T> | { readonly prototype: T } | { readonly metadata: bigint; wrap(p: bigint): T };

export interface SwiftMetatype<T> {
  readonly metadata: bigint;
  readonly [made]?: T;
}

/** Two-way access to a value: `bind(model, "name")`, or a view's `state`.
 *  `type` is what it holds, where a value that may be null cannot show it. */
export interface Bound<T> {
  value: T;
  readonly type?: Metatype<unknown> | undefined;
}

/** An Objective-C object: a wrapper from `generated/objc/`, or one Swift gave. */
export interface ObjCObject {
  readonly _ptr: bigint;
}

/** What a builder closure returns: one view, or a list with gaps in it. */
export type Content<T> = T | readonly (T | null | undefined | false)[];

/** An `inout` argument of a closure: `value` is all of it, and what a Swift
 *  value has acts on it in place. Only while the closure runs. */
export type Inout<T> = { value: T } & (T extends SwiftObject ? T : unknown);
