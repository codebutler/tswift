/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a collection's title, description, and list of landmarks.
*/

import { bind, Edge, Font, HStack, Spacer, Text, View, VStack } from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";
import { LandmarksGrid } from "@examples/landmarks/Views/Landmarks/Landmark Grid/LandmarksGrid";

/** A view that shows a collection's title, description, and list of landmarks. */
export class CollectionDetailDisplayView extends View {
  constructor(private readonly collection: LandmarkCollection) {
    super();
  }

  body() {
    const { collection } = this;
    return VStack(() => [
      HStack(() => [
        Text({ verbatim: collection.name })
          .font(Font.largeTitle)
          .fontWeight(Font.Weight.medium)
          .fixedSize({ horizontal: false, vertical: true })
          .padding([Edge.Set.top]),
        Spacer(),
      ]),
      HStack(() => [
        Text({ verbatim: collection.description })
          .font(Font.title2)
          .padding([Edge.Set.top, Edge.Set.bottom])
          .fixedSize({ horizontal: false, vertical: true }),
        Spacer(),
      ]),
      new LandmarksGrid({ landmarks: bind(collection, "landmarks"), forEditing: false }),
    ]).padding([Edge.Set.leading, Edge.Set.trailing], Constants.leadingContentInset);
  }
}
