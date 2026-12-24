/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a single landmark in a grid.
*/

import {
  Alignment,
  Color,
  ContentMode,
  Edge,
  Font,
  Image,
  Text,
  TextAlignment,
  View,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ReadabilityRoundedRectangle } from "@examples/landmarks/Views/Landmarks/Landmarks View/ReadabilityRoundedRectangle";

/** A view that shows a single landmark in a grid. */
export class LandmarkGridItemView extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const { landmark } = this;
    return (
      Image(landmark.thumbnailImageName)
        .resizable()
        .aspectRatio(1, { contentMode: ContentMode.fill })
        .overlay(() => new ReadabilityRoundedRectangle())
        .clipped()
        .cornerRadius(Constants.cornerRadius)
        .overlay({ alignment: Alignment.bottom }, () =>
          Text(landmark.name)
            .font(Font.title3)
            .multilineTextAlignment(TextAlignment.center)
            .foregroundColor(Color.white)
            .padding(Edge.Set.bottom),
        )
        .draggable(landmark.transferable)
    );
  }
}
