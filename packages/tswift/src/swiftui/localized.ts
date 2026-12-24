/**
 * Localized strings with values in them: Swift's `"\\(count) items"`.
 *
 *     Text(localizedKey`${BigInt(collection.landmarks.length)} items`)
 *     String({ localized: localized`up to ${height}` })
 *
 * The string looked up has a format where each value goes: `%@` for text,
 * `%lld` for a whole number (a bigint, Swift's `Int`), `%lf` for a number.
 */
import type { LocalizedStringKey } from "../../generated/api/SwiftUI";
import type { String$LocalizationValue } from "../../generated/api/Swift";
import { typeObject } from "./swift";

interface Interpolation {
  appendLiteral(text: string): void;
  appendInterpolation(value: unknown): void;
}
interface Interpolated<T> {
  (from: { stringInterpolation: Interpolation }): T;
  StringInterpolation(size: { literalCapacity: number; interpolationCount: number }): Interpolation;
}

function template<T>(context: string) {
  return (strings: TemplateStringsArray, ...values: unknown[]): T => {
    const type = typeObject<Interpolated<T>>(context);
    const text = type.StringInterpolation({
      literalCapacity: strings.join("").length,
      interpolationCount: values.length,
    });
    strings.forEach((literal, i) => {
      text.appendLiteral(literal);
      if (i < values.length) text.appendInterpolation(values[i]);
    });
    return type({ stringInterpolation: text });
  };
}

/** A key for a SwiftUI view to look up. */
export const localizedKey = template<LocalizedStringKey>("SwiftUI.LocalizedStringKey");

/** A string for `String({ localized })` or a `LocalizedStringResource`. */
export const localized = template<String$LocalizationValue>("Swift.String.LocalizationValue");
