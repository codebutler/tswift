/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A button for adding or removing a landmark from the list of favorite landmarks.
*/

import { Button, Label, SymbolVariants, View } from "tswift/SwiftUI";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";

/** A button for adding or removing a landmark from the list of favorite landmarks. */
export class LandmarkFavoriteButton extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const modelData = this.model(ModelData);
    const { landmark } = this;
    return Button(
      { action: () => modelData.toggleFavorite(landmark) },
      () => new FavoriteButtonLabel(modelData.isFavorite(landmark)),
    );
  }
}

class FavoriteButtonLabel extends View {
  constructor(private readonly isFavorite: boolean) {
    super();
  }

  body() {
    return Label(this.isFavorite ? "Unfavorite" : "Favorite", {
      systemImage: "heart",
    }).symbolVariant(this.isFavorite ? SymbolVariants.fill : SymbolVariants.none);
  }
}
