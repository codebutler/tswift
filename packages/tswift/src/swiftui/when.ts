/**
 * Content that is there under a condition: `if` in a SwiftUI builder.
 *
 *     VStack(() => [
 *       Text("Badges"),
 *       when(expanded, () => List(…)),
 *       when(editing, () => Editor(), () => Display()),
 *       when(selected, (landmark) => Detail(landmark)),
 *     ])
 *
 * `expanded && List(…)` works too, but gives the list a different type each
 * way, and SwiftUI starts over with content whose type changes: nothing in it
 * animates or keeps its place. These have one type, whichever way it goes.
 */
import { now } from "../runtime/function-call";
import type { SwiftValue } from "../value";
import { swift, valueObject } from "./swift";

type Part<T> = T | readonly (T | null | undefined | false)[];

const made = (content: unknown): SwiftValue =>
  Array.isArray(content) ? swift.content(content) : swift.value(content);
const isView = (value: SwiftValue): boolean =>
  swift.types.witness(value.metadata, "SwiftUI.View") !== 0n;
const erased = (value: SwiftValue): SwiftValue =>
  now(swift.call("SwiftUI.AnyView", "init", [value]))!;

/** A value that may be missing. Not a boolean, of which nobody could tell
 *  whether it is asked if there is one or if it is true. */
type Value = string | number | bigint | object;

/**
 * Swift's `if`, or `if`/`else`, of a condition. Its type is made of its
 * branches' types, so each branch runs to show its own, also when it is not
 * the one shown.
 *
 * Of anything else it is Swift's `if let`: `then` is given the value, and runs
 * only if there is one. Zero and an empty string are values. What `then` makes
 * of a missing one cannot be known, so views are type-erased; other content is
 * left out.
 */
export function when<T>(condition: boolean, then: () => Part<T>): T;
export function when<T, U>(
  condition: boolean,
  then: () => Part<T>,
  otherwise: () => Part<U>,
): T | U;
export function when<V extends Value, T>(
  value: V | null | undefined,
  then: (value: V) => Part<T>,
): T | null;
export function when<V extends Value, T, U>(
  value: V | null | undefined,
  then: (value: V) => Part<T>,
  otherwise: () => Part<U>,
): T | U;
export function when(
  value: unknown,
  then: (value?: unknown) => unknown,
  otherwise?: () => unknown,
): unknown {
  return typeof value === "boolean"
    ? ifTrue(value, then, otherwise)
    : ifThere(value, then, otherwise);
}

function ifTrue(condition: boolean, then: () => unknown, otherwise?: () => unknown): unknown {
  const first = made(then());
  return valueObject(
    otherwise
      ? swift.either(condition, [first, made(otherwise())])
      : swift.optional(first.metadata, condition ? first : null),
  );
}

function ifThere(
  value: unknown,
  then: (value: unknown) => unknown,
  otherwise?: () => unknown,
): unknown {
  const present = value !== null && value !== undefined;
  const anyView = swift.types.nominal("SwiftUI.AnyView", []);
  if (!present && !otherwise) return valueObject(swift.optional(anyView, null));
  const content = made(present ? then(value) : otherwise!());
  if (!isView(content)) return valueObject(content);
  const view = erased(content);
  return valueObject(
    otherwise ? swift.either(present, [view, view]) : swift.optional(anyView, view),
  );
}
