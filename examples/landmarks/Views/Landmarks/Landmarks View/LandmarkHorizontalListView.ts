/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that scrolls a list of landmarks horizontally.
*/

import {
  Axis,
  ContentMode,
  ForEach,
  LazyHStack,
  NavigationLink,
  PrimitiveButtonStyle,
  ScrollView,
  Spacer,
  View,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { LandmarkListItemView } from "@examples/landmarks/Views/Landmarks/Landmarks View/LandmarkListItemView";

/** A view that scrolls a list of landmarks horizontally. */
export class LandmarkHorizontalListView extends View {
  constructor(private readonly landmarkList: readonly Landmark[]) {
    super();
  }

  body() {
    return ScrollView(Axis.Set.horizontal, { showsIndicators: false }, () =>
      LazyHStack({ spacing: Constants.standardPadding }, () => [
        Spacer().frame({ width: Constants.standardPadding }),
        ForEach(this.landmarkList, (landmark) =>
          NavigationLink({ value: landmark }, () =>
            new LandmarkListItemView(landmark).aspectRatio(Constants.landmarkListItemAspectRatio, {
              contentMode: ContentMode.fill,
            }),
          ).buttonStyle(PrimitiveButtonStyle.plain),
        ),
      ]),
    );
  }
}
