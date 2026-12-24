/** Preferences: what views tell the ones around them. */
import type * as SwiftUI from "../../generated/api/SwiftUI";
import { adapters, preferences } from "./adapters";
import { swift } from "./swift";
import type { Metatype, SwiftMetatype } from "./types";

/**
 * A key written in TypeScript, Swift's `PreferenceKey`:
 *
 *     const Widest = preferenceKey(0, Math.max);
 *     Text("a").preference({ key: Widest, value: 80 })
 *     list.onPreferenceChange(Widest, (width) => …)
 *
 * `reduce` puts together what two views say, the first one's value first. What
 * the key holds has the type of `defaultValue`; for one that may be null, `type`
 * says it.
 */
export function preferenceKey<T>(
  defaultValue: T,
  reduce: (value: T, next: T) => T,
  type?: Metatype<NonNullable<T>>,
): SwiftMetatype<SwiftUI.PreferenceKey<T>> {
  const holds = type ? swift.optionalOf(swift.typeNamed(type)) : swift.value(defaultValue).metadata;
  const metadata = adapters().bs_ui_preference_type(BigInt(preferences.size), holds) as bigint;
  preferences.set(metadata, (value, next, out) => {
    const made =
      value === 0n
        ? defaultValue
        : reduce(swift.toJS(value, holds) as T, swift.toJS(next, holds) as T);
    swift.write(out, holds, made);
  });
  return { metadata };
}
