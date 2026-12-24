/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a single landmark, with an image and description.
*/

import {
  Axis,
  Button,
  ContentMode,
  Edge,
  Font,
  HorizontalAlignment,
  Image,
  ScrollView,
  ShareLink,
  SpacerSizing,
  Text,
  TextSelectability,
  ToolbarDefaultItemKind,
  ToolbarItem,
  ToolbarItemGroup,
  ToolbarSpacer,
  View,
  VStack,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import {
  flexibleHeaderContent,
  flexibleHeaderScrollView,
} from "@examples/landmarks/Views/Landmarks/FlexibleHeader";
import { LandmarkCollectionsMenu } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkCollectionsMenu";
import { LandmarkFavoriteButton } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkFavoriteButton";

/** A view that shows a single landmark, with an image and description. */
export class LandmarkDetailView extends View {
  constructor(readonly landmark: Landmark) {
    super();
  }

  body() {
    const { landmark } = this;
    const modelData = this.model(ModelData);
    return (
      ScrollView(Axis.Set.vertical, () =>
        VStack(
          { alignment: HorizontalAlignment.leading, spacing: Constants.landmarkImagePadding },
          () => [
            Image(landmark.backgroundImageName)
              .resizable()
              .aspectRatio({ contentMode: ContentMode.fill })
              .frame({ minWidth: 0, maxWidth: Infinity, minHeight: 0, maxHeight: Infinity })
              .backgroundExtensionEffect()
              .modifier(flexibleHeaderContent()),

            VStack({ alignment: HorizontalAlignment.leading }, () => [
              Text(landmark.name)
                .font(Font.title)
                .fontWeight(Font.Weight.bold),

              Text(landmark.description).textSelection(TextSelectability.enabled),
            ])
              .padding(Edge.Set.leading, Constants.leadingContentInset)
              .padding(Edge.Set.trailing, Constants.leadingContentInset * 2),
          ],
        ),
      )
        .modifier(flexibleHeaderScrollView())
        .toolbar(() => [
          ToolbarSpacer(SpacerSizing.flexible),

          ToolbarItem(() =>
            ShareLink({ item: landmark.transferable, preview: landmark.sharePreview }),
          ),

          ToolbarSpacer(SpacerSizing.fixed),

          ToolbarItemGroup(() => [
            new LandmarkFavoriteButton(landmark),
            new LandmarkCollectionsMenu(landmark),
          ]),

          ToolbarSpacer(SpacerSizing.fixed),

          ToolbarItem(() =>
            Button("Info", { systemImage: "info" }, () => {
              modelData.selectedLandmark = landmark;
              modelData.isLandmarkInspectorPresented = !modelData.isLandmarkInspectorPresented;
            }),
          ),
        ])
        .toolbar({ removing: ToolbarDefaultItemKind.title })
        .ignoresSafeArea({ edges: Edge.Set.top })
    );
  }
}
