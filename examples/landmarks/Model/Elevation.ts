/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
An enumeration of methods to express elevation for a landmark.
*/

import { FormatStyle, Measurement, MeasurementFormatUnitUsage } from "tswift/Foundation";
import type { NSUnitArea } from "tswift/objc/Foundation/NSUnitArea";
import { NSUnitLength } from "tswift/objc/Foundation/NSUnitLength";
import { specialized } from "tswift";

export type Elevation =
  | { readonly kind: "fixed"; readonly elevation: Measurement }
  | { readonly kind: "openRange"; readonly high: Measurement }
  | { readonly kind: "closedRange"; readonly low: Measurement; readonly high: Measurement };

export const Elevation = {
  fixed: (elevation: Measurement): Elevation => ({ kind: "fixed", elevation }),
  openRange: ({ high }: { high: Measurement }): Elevation => ({ kind: "openRange", high }),
  closedRange: ({ low, high }: { low: Measurement; high: Measurement }): Elevation => ({
    kind: "closedRange",
    low,
    high,
  }),
};

/** A measurement in the unit it was made in: "300 m". */
export function formatted(
  measurement: Measurement,
  unit: typeof NSUnitLength | typeof NSUnitArea = NSUnitLength,
): string {
  return measurement.formatted(
    FormatStyle.measurement({
      width: specialized(Measurement, unit).FormatStyle.UnitWidth.abbreviated,
      usage: specialized(MeasurementFormatUnitUsage, unit).asProvided,
    }),
  ) as string;
}
