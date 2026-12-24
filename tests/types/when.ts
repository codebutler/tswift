/** What `when` takes and gives. `tsc` checks this file; nothing runs it. */
import { Text, when } from "tswift/SwiftUI";
import type * as SwiftUI from "tswift/SwiftUI";

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const is = <A, B>(same: Same<A, B>): void => void same;

declare const on: boolean;
declare const maybe: boolean | undefined;
declare const name: string | null;
declare const count: number | undefined;

const shown = when(on, () => Text("a"));
is<typeof shown, SwiftUI.Text>(true);

const named = when(name, (n) => {
  is<typeof n, string>(true);
  return Text(n);
});
is<typeof named, SwiftUI.Text | null>(true);

when(
  count,
  (n) => {
    is<typeof n, number>(true);
    return Text(`${n}`);
  },
  () => Text("none"),
);

// Would it ask whether there is one, or whether it is true?
// @ts-expect-error
when(maybe, () => Text("a"));
// @ts-expect-error: a condition gives its content nothing
when(on, (value: boolean) => Text(`${value}`));
