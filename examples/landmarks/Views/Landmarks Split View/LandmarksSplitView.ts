/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that establishes split view navigation for the app.
*/

import {
  bind,
  EmptyView,
  ForEach,
  Label,
  List,
  NavigationLink,
  NavigationSplitView,
  NavigationSplitViewColumn,
  NavigationStack,
  Section,
  View,
  when,
} from "tswift/SwiftUI";
import { Landmark } from "@examples/landmarks/Model/Landmark";
import { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { showsBadges } from "@examples/landmarks/Views/Badges/BadgesView";
import { CollectionDetailView } from "@examples/landmarks/Views/Collections/Collection Detail/CollectionDetailView";
import { LandmarkDetailInspectorView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailInspectorView";
import { LandmarkDetailView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailView";
import { NavigationOptions } from "@examples/landmarks/Views/Landmarks Split View/NavigationOptions";

/** A view that establishes split view navigation for the app. */
export class LandmarksSplitView extends View {
  private readonly preferredColumn = this.state(() => NavigationSplitViewColumn.detail);

  body() {
    const modelData = this.model(ModelData);
    return (
      NavigationSplitView(
        {
          preferredCompactColumn: this.preferredColumn,
          sidebar: () =>
            List(() =>
              Section(() =>
                ForEach(NavigationOptions.mainPages, (page) =>
                  NavigationLink({ value: page }, () =>
                    Label(page.name, { systemImage: page.symbolName }),
                  ),
                ),
              ),
            )
              .navigationDestination({ for: NavigationOptions }, (page) =>
                NavigationStack({ path: bind(modelData, "path") }, () => page.viewForPage())
                  .navigationDestination(
                    { for: Landmark },
                    (landmark) => new LandmarkDetailView(landmark),
                  )
                  .navigationDestination(
                    { for: LandmarkCollection },
                    (collection) => new CollectionDetailView(collection),
                  )
                  .modifier(showsBadges()),
              )
              .frame({ minWidth: 150 }),
        },
        () =>
          NavigationStack({ path: bind(modelData, "path") }, () =>
            NavigationOptions.landmarks.viewForPage(),
          )
            .navigationDestination(
              { for: Landmark },
              (landmark) => new LandmarkDetailView(landmark),
            )
            .modifier(showsBadges()),
      )
        // Adds global search, where the system positions the search bar automatically
        // in content views.
        .searchable({ text: bind(modelData, "searchString"), prompt: "Search" })
        // Adds the inspector, which the landmark detail view uses to display
        // additional information.
        .inspector({ isPresented: bind(modelData, "isLandmarkInspectorPresented") }, () =>
          when(
            modelData.selectedLandmark,
            (landmark) =>
              new LandmarkDetailInspectorView(
                landmark,
                bind(modelData, "isLandmarkInspectorPresented"),
              ),
            () => EmptyView(),
          ),
        )
    );
  }
}
