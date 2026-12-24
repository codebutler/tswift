/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows the featured landmark with a large image.
*/

import {
  Alignment,
  Button,
  Color,
  ContentMode,
  Edge,
  Font,
  Image,
  NavigationLink,
  PrimitiveButtonStyle,
  Text,
  View,
  VStack,
} from "tswift/SwiftUI";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";

/** A view that shows the featured landmark with a large image. */
export class LandmarkFeaturedItemView extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const { landmark } = this;
    const modelData = this.model(ModelData);
    return NavigationLink({ value: landmark }, () =>
      Image({ decorative: landmark.backgroundImageName })
        .resizable()
        .aspectRatio({ contentMode: ContentMode.fill })
        .frame({ minWidth: 0, maxWidth: Infinity, minHeight: 0, maxHeight: Infinity })
        .clipped()
        .backgroundExtensionEffect()
        .overlay({ alignment: Alignment.bottom }, () =>
          VStack(() => [
            Text("Featured Landmark", {
              comment: "Big headline in the main image of featured landmarks.",
            })
              .font(Font.subheadline)
              .fontWeight(Font.Weight.bold)
              .foregroundColor(Color.white)
              .opacity(0.8),
            Text(landmark.name)
              .font(Font.largeTitle)
              .fontWeight(Font.Weight.bold)
              .foregroundColor(Color.white),
            Button("Learn More", () => {
              modelData.path.append(landmark);
            })
              .buttonStyle(PrimitiveButtonStyle.glassProminent)
              .padding(Edge.Set.bottom, Constants.learnMorePadding),
          ]).padding([Edge.Set.bottom], Constants.learnMoreBottomPadding),
        ),
    ).buttonStyle(PrimitiveButtonStyle.plain);
  }
}
