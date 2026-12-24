/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a person's favorite landmarks and custom landmark collections.
*/

import {
  Axis,
  Button,
  Edge,
  Font,
  HStack,
  Image,
  LazyVStack,
  SafeAreaRegions,
  ScrollView,
  Spacer,
  Text,
  ToolbarItem,
  ToolbarItemPlacement,
  View,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import { Landmark } from "@examples/landmarks/Model/Landmark";
import { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { LandmarkDetailView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailView";
import { LandmarkHorizontalListView } from "@examples/landmarks/Views/Landmarks/Landmarks View/LandmarkHorizontalListView";
import { CollectionDetailView } from "@examples/landmarks/Views/Collections/Collection Detail/CollectionDetailView";
import { CollectionsGrid } from "@examples/landmarks/Views/Collections/Collections/CollectionsGrid";

/** A view that shows a person's favorite landmarks and custom landmark collections. */
export class CollectionsView extends View {
  body() {
    const modelData = this.model(ModelData);
    return (
      ScrollView(Axis.Set.vertical, () =>
        LazyVStack(() => [
          HStack(() => [
            new CollectionTitleView("Favorites", "Section title above favorite collections."),
            Spacer(),
          ]).padding(Edge.Set.leading, Constants.leadingContentInset),
          new LandmarkHorizontalListView(
            modelData.favoritesCollection.landmarks,
          ).containerRelativeFrame(Axis.Set.vertical, (height) =>
            Math.max(
              height * Constants.landmarkListPercentOfHeight,
              Constants.landmarkListMinimumHeight,
            ),
          ),
          HStack(() => [
            new CollectionTitleView(
              "My Collections",
              "Section title above the person's collections.",
            ),
            Spacer(),
          ]).padding(Edge.Set.leading, Constants.leadingContentInset),
          new CollectionsGrid().padding(Edge.Set.leading, Constants.leadingContentInset),
        ]),
      )
        .ignoresSafeArea(SafeAreaRegions.keyboard, { edges: [Edge.Set.bottom] })
        .navigationTitle("Collections")
        .toolbar(() =>
          ToolbarItem({ placement: ToolbarItemPlacement.automatic }, () =>
            Button(
              {
                action: () => {
                  modelData.path.append(modelData.addUserCollection());
                },
              },
              () => Image({ systemName: "plus" }),
            ),
          ),
        )
        .navigationDestination({ for: Landmark }, (landmark) => new LandmarkDetailView(landmark))
        .navigationDestination(
          { for: LandmarkCollection },
          (collection) => new CollectionDetailView(collection),
        )
    );
  }
}

class CollectionTitleView extends View {
  constructor(
    private readonly title: string,
    private readonly comment: string,
  ) {
    super();
  }

  body() {
    return (
      Text(this.title, { comment: this.comment })
        .font(Font.title2)
        .bold()
        .padding(Edge.Set.top, Constants.titleTopPadding)
    );
  }
}
