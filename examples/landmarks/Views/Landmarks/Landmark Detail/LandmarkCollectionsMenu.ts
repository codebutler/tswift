/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A menu a person uses to add or remove a landmark from a collection.
*/

import { ForEach, Menu, Text, Toggle, View, Visibility } from "tswift/SwiftUI";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";

/** A menu a person uses to add or remove a landmark from a collection. */
export class LandmarkCollectionsMenu extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const modelData = this.model(ModelData);
    return Menu("Collections", { systemImage: "book.closed" }, () =>
      ForEach(modelData.userCollections, (collection) =>
        Toggle({ isOn: collection.contains(this.landmark) }, () =>
          Text({ verbatim: collection.name }),
        ),
      ),
    ).menuIndicator(Visibility.hidden);
  }
}
