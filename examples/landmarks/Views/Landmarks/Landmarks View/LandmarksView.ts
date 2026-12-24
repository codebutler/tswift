/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a featured landmark, and other landmarks organized by continent.
*/

import {
  Axis,
  Edge,
  Font,
  ForEach,
  Group,
  HorizontalAlignment,
  LazyVStack,
  SafeAreaRegions,
  ScrollView,
  Text,
  ToolbarDefaultItemKind,
  View,
  when,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import {
  flexibleHeaderContent,
  flexibleHeaderScrollView,
} from "@examples/landmarks/Views/Landmarks/FlexibleHeader";
import { LandmarkDetailView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailView";
import { LandmarkFeaturedItemView } from "@examples/landmarks/Views/Landmarks/Landmarks View/LandmarkFeaturedItemView";
import { LandmarkHorizontalListView } from "@examples/landmarks/Views/Landmarks/Landmarks View/LandmarkHorizontalListView";

/** A view that shows a featured landmark, and other landmarks organized by continent. */
export class LandmarksView extends View {
  readonly isSearching = this.environmentValue<boolean>("isSearching");

  body() {
    const modelData = this.model(ModelData);
    return (
      ScrollView({ showsIndicators: false }, () =>
        LazyVStack(
          { alignment: HorizontalAlignment.leading, spacing: Constants.standardPadding },
          () => [
            new LandmarkFeaturedItemView(modelData.featuredLandmark!).modifier(
              flexibleHeaderContent(),
            ),
            ForEach(ModelData.orderedContinents, (continent) =>
              Group(() => [
                new ContinentTitleView(continent.name),
                when(modelData.landmarksByContinent.get(continent), (landmarkList) =>
                  new LandmarkHorizontalListView(landmarkList).containerRelativeFrame(
                    Axis.Set.vertical,
                    (height) =>
                      Math.max(
                        height * Constants.landmarkListPercentOfHeight,
                        Constants.landmarkListMinimumHeight,
                      ),
                  ),
                ),
              ]),
            ),
          ],
        ),
      )
        .modifier(flexibleHeaderScrollView())
        .ignoresSafeArea(SafeAreaRegions.keyboard)
        .ignoresSafeArea({ edges: Edge.Set.top })
        .toolbar({ removing: ToolbarDefaultItemKind.title })
        .navigationDestination({ for: Landmark }, (landmark) => new LandmarkDetailView(landmark))
    );
  }
}

class ContinentTitleView extends View {
  constructor(private readonly title: string) {
    super();
  }

  body() {
    return (
      Text({ verbatim: this.title })
        .font(Font.title2)
        .bold()
        .padding(Edge.Set.top, Constants.titleTopPadding)
        .padding(Edge.Set.bottom, Constants.titleBottomPadding)
        .padding(Edge.Set.leading, Constants.leadingContentInset)
    );
  }
}
