/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a single landmark in a list.
*/

import {
  Alignment,
  Color,
  ContentMode,
  Edge,
  Font,
  Image,
  ShareLink,
  Text,
  TextAlignment,
  View,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { LandmarkCollectionsMenu } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkCollectionsMenu";
import { LandmarkFavoriteButton } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkFavoriteButton";
import { ReadabilityRoundedRectangle } from "@examples/landmarks/Views/Landmarks/Landmarks View/ReadabilityRoundedRectangle";

/** A view that shows a single landmark in a list. */
export class LandmarkListItemView extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const { landmark } = this;
    return (
      Image(landmark.thumbnailImageName)
        .resizable()
        .aspectRatio({ contentMode: ContentMode.fill })
        .frame({ minWidth: 0, maxWidth: Infinity, minHeight: 0, maxHeight: Infinity })
        .overlay(() => new ReadabilityRoundedRectangle())
        .clipped()
        .cornerRadius(Constants.cornerRadius)
        .overlay({ alignment: Alignment.bottom }, () =>
          Text(landmark.name)
            .font(Font.title3)
            .fontWeight(Font.Weight.semibold)
            .multilineTextAlignment(TextAlignment.center)
            .foregroundColor(Color.white)
            .padding(Edge.Set.bottom),
        )
        .contextMenu(() => [
          ShareLink({ item: landmark.transferable, preview: landmark.sharePreview }),
          new LandmarkFavoriteButton(landmark),
          new LandmarkCollectionsMenu(landmark),
        ])
        .draggable(landmark.transferable)
    );
  }
}
