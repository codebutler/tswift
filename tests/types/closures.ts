/** What a closure is given has its type. `tsc` checks this file; nothing runs it. */
import { Color, DragGesture, EnvironmentValues, MagnifyGesture, Text } from "tswift/SwiftUI";
import * as Swift from "tswift/Swift";
import { preferenceKey } from "tswift/internal/swiftui/preference-key";
import { keyPath } from "tswift/internal/swiftui/swift";
import type { Inout } from "tswift/internal/swiftui/types";

/** An error unless `T` is `U` and no other type. */
declare function same<T, U>(
  ...proof: [T] extends [U] ? ([U] extends [T] ? [] : [T, U]) : [T, U]
): void;

// An associated type of the value itself, also after another call.
DragGesture()
  .onChanged((v) => {
    same<typeof v, DragGesture.Value>();
    v.translation.width.toFixed();
  })
  .onEnded((v) => {
    same<typeof v, DragGesture.Value>();
  });
MagnifyGesture().onChanged((v) => {
  v.magnification.toFixed();
});

// One of an argument.
const Height = preferenceKey(0, (a: number, b: number) => Math.max(a, b));
Text("a").onPreferenceChange(Height, (h) => {
  same<typeof h, number>();
});
Text("a").onPreferenceChange(Height, (h: number) => {
  h.toFixed();
});
Text("a").overlayPreferenceValue(Height, (h) => Color.red.frame({ height: h }));
Text("a").preference({ key: Height, value: 3 });
// @ts-expect-error The key holds a number.
Text("a").preference({ key: Height, value: "three" });

// What a generic type is of.
Text("a").dropDestination({ for: Color }, (items) => {
  items.forEach((c) => {
    c.opacity(0.5);
  });
});

// What a sequence is of, a JavaScript one too.
Text("a").phaseAnimator([1, 2, 3], (view, phase) => {
  same<typeof phase, number>();
  return view.opacity(phase);
});
Text("a").phaseAnimator(["a", "b"], (view, phase) => view.help(phase.toUpperCase()));
Swift.Array(["b", "a"])
  .sorted()
  .forEach((s) => {
    same<typeof s, string>();
  });
Swift.stride({ from: 0, to: 5, by: 1 })
  .forEach((n) => {
    same<typeof n, number>();
  });
Swift.Array([1n, 2n])
  .forEach((n) => {
    same<typeof n, number | bigint>();
  });
Text("a").phaseAnimator([1n, 2n], (view, phase) => {
  same<typeof phase, number | bigint>();
  return view;
});

// A value given to a closure is not only the one that was passed.
same<ReturnType<typeof Swift.max<1 | 2>>, number>();

// What nothing shows can be said.
const three: Promise<number> = Swift.withCheckedThrowingContinuation<number>((c) => {
  c.resume({ returning: 3 });
});
Text("a").transformEnvironment(keyPath(EnvironmentValues, "lineSpacing"), (v: Inout<number>) => {
  v.value += 1;
});

// `Array` is an array of anything, and one of numbers is none of strings.
declare const numbers: Swift.Array<number>;
const anything: Swift.Array = numbers;
// @ts-expect-error
const strings: Swift.Array<string> = numbers;
export const used = [three, anything, strings];
