/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a group of landmarks in a grid.
*/

import {
  type Binding,
  ForEach,
  GridItem,
  LazyVGrid,
  NavigationLink,
  PrimitiveButtonStyle,
  ScrollView,
  View,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { LandmarkGridItemView } from "@examples/landmarks/Views/Landmarks/Landmark Grid/LandmarkGridItemView";

/** A view that shows a group of landmarks in a grid. */
export class LandmarksGrid extends View {
  private readonly landmarks: Binding<readonly Landmark[]>;
  private readonly forEditing: boolean;

  constructor(options: { landmarks: Binding<readonly Landmark[]>; forEditing: boolean }) {
    super();
    this.landmarks = options.landmarks;
    this.forEditing = options.forEditing;
  }

  body() {
    return ScrollView(() =>
      LazyVGrid({ columns: this.columns, spacing: Constants.landmarkGridSpacing }, () =>
        ForEach(this.landmarks.value, (landmark) =>
          this.forEditing
            ? new LandmarkGridItemView(landmark)
            : NavigationLink(
                { value: landmark },
                () => new LandmarkGridItemView(landmark),
              ).buttonStyle(PrimitiveButtonStyle.plain),
        ),
      ),
    );
  }

  private get columns(): GridItem[] {
    const [minimum, maximum] = this.forEditing
      ? [Constants.landmarkGridItemEditingMinSize, Constants.landmarkGridItemEditingMaxSize]
      : [Constants.landmarkGridItemMinSize, Constants.landmarkGridItemMaxSize];
    return [
      GridItem(GridItem.Size.adaptive({ minimum, maximum }), {
        spacing: Constants.landmarkGridSpacing,
      }),
    ];
  }
}
