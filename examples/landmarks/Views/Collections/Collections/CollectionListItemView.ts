/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that represents a single landmark collection in a grid.
*/

import { Font, HierarchicalShapeStyle, localizedKey, Text, View, VStack } from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";

/** A view that represents a single landmark collection in a grid. */
export class CollectionListItemView extends View {
  constructor(private readonly collection: LandmarkCollection) {
    super();
  }

  body() {
    const { collection } = this;
    return VStack(() => [
      collection
        .imageForListItem()
        .cornerRadius(Constants.cornerRadius),
      Text({ verbatim: collection.name }),
      Text(localizedKey`${BigInt(collection.landmarks.length)} items`)
        .font(Font.callout)
        .foregroundStyle(HierarchicalShapeStyle.secondary),
    ]);
  }
}
