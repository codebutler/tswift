/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that adds a gradient over an image to aid legibility for a text overlay.
*/

import { Axis, Color, LinearGradient, RoundedRectangle, UnitPoint, View } from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";

/** A view that adds a gradient over an image to improve legibility for a text overlay. */
export class ReadabilityRoundedRectangle extends View {
  body() {
    return (
      RoundedRectangle({ cornerRadius: Constants.cornerRadius })
        .foregroundStyle(Color.clear)
        .background(
          LinearGradient({
            colors: [Color.black.opacity(0.8), Color.clear],
            startPoint: UnitPoint.bottom,
            endPoint: UnitPoint.center,
          }),
        )
        .containerRelativeFrame(Axis.Set.vertical)
        .clipped()
    );
  }
}
