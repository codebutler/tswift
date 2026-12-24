/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a grid of landmark collections.
*/

import {
  Edge,
  ForEach,
  GridItem,
  HorizontalAlignment,
  LazyVGrid,
  NavigationLink,
  PrimitiveButtonStyle,
  ScrollView,
  View,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { CollectionListItemView } from "@examples/landmarks/Views/Collections/Collections/CollectionListItemView";

/** A view that shows a grid of landmark collections. */
export class CollectionsGrid extends View {
  body() {
    const modelData = this.model(ModelData);
    return ScrollView(() =>
      LazyVGrid(
        {
          columns: this.columns,
          alignment: HorizontalAlignment.leading,
          spacing: Constants.collectionGridSpacing,
        },
        () =>
          ForEach(modelData.userCollections, (collection) =>
            NavigationLink(
              { value: collection },
              () => new CollectionListItemView(collection),
            ).buttonStyle(PrimitiveButtonStyle.plain),
          ),
      ),
    ).padding(Edge.Set.trailing, Constants.standardPadding);
  }

  private get columns(): GridItem[] {
    return [
      GridItem(
        GridItem.Size.adaptive({
          minimum: Constants.collectionGridItemMinSize,
          maximum: Constants.collectionGridItemMaxSize,
        }),
        { spacing: Constants.collectionGridSpacing },
      ),
    ];
  }
}
