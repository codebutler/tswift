/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a single landmark on a map.
*/

import { Map, MapCameraPosition, Marker } from "tswift/_MapKit_SwiftUI";
import type { MKMapItem } from "tswift/objc/MapKit/MKMapItem";
import { View } from "tswift/SwiftUI";
import type { Landmark } from "@examples/landmarks/Model/Landmark";

/** A view that shows a single landmark on a map. */
export class LandmarkDetailMapView extends View {
  private readonly mapCameraPositionForLandmark = this.state(() => MapCameraPosition.automatic);

  constructor(
    private readonly landmark: Landmark,
    private readonly landmarkMapItem: MKMapItem | null,
  ) {
    super();
  }

  body() {
    const { landmark, landmarkMapItem } = this;
    return Map({ position: this.mapCameraPositionForLandmark, interactionModes: [] }, () =>
      landmarkMapItem ? Marker({ item: landmarkMapItem }) : [],
    ).onAppear(() => {
      this.mapCameraPositionForLandmark.value = MapCameraPosition.region(landmark.coordinateRegion);
    });
  }
}
