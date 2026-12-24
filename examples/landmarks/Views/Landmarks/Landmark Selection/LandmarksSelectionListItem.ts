/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a single landmark in a selection list.
*/

import {
  type Binding,
  Color,
  ContentMode,
  Edge,
  Font,
  HStack,
  Image,
  Spacer,
  SymbolRenderingMode,
  Text,
  View,
  when,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";

/** A view that shows a single landmark in a selection list. */
export class LandmarksSelectionListItem extends View {
  constructor(
    private readonly landmark: Landmark,
    private readonly landmarks: Binding<readonly Landmark[]>,
  ) {
    super();
  }

  body() {
    const { landmark, landmarks } = this;
    return HStack(() => [
      Image(landmark.thumbnailImageName)
        .resizable()
        .aspectRatio({ contentMode: ContentMode.fill })
        .frame(Constants.landmarkSelectionImageSize)
        .cornerRadius(Constants.landmarkSelectionImageCornerRadius)
        .padding(Edge.Set.trailing, Constants.standardPadding),
      Text(landmark.name).font(Font.title3),
      Spacer(),
      when(
        landmarks.value.includes(landmark),
        () =>
          Image({ systemName: "checkmark.circle.fill" })
            .symbolRenderingMode(SymbolRenderingMode.palette)
            .foregroundStyle(Color.white, Color.indigo)
            .font(Font.title)
            .padding(Edge.Set.trailing, Constants.standardPadding),
        () =>
          Image({ systemName: "circle" })
            .symbolRenderingMode(SymbolRenderingMode.palette)
            .foregroundStyle(Color.gray)
            .font(Font.title)
            .padding(Edge.Set.trailing, Constants.standardPadding),
      ),
    ]);
  }
}
