/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that presents all the landmarks in a global map.
*/

import {
  Map,
  MapStyle,
  Marker,
  PointOfInterestCategories,
  UserAnnotation,
} from "tswift/_MapKit_SwiftUI";
import * as C from "tswift/__C";
import { ForEach, ToolbarDefaultItemKind, View, when } from "tswift/SwiftUI";
import { MKMapItem } from "tswift/objc/MapKit/MKMapItem";
import { LocationFinder } from "@examples/landmarks/Model/LocationFinder";
import { ModelData } from "@examples/landmarks/Model/ModelData";

/** A view that presents all the landmarks in a global map. */
export class MapView extends View {
  private readonly selected = this.state<C.MKMapItem | null>(null, C.MKMapItem);

  body() {
    const modelData = this.model(ModelData);
    return (
      Map({ selection: this.selected }, () => [
        ForEach(
          modelData.mapItemsForLandmarks,
          {
            example: () =>
              MKMapItem.alloc()
                .init(),
          },
          (item) => Marker({ item }),
        ).mapItemDetailSelectionAccessory(),
        when(Boolean(modelData.locationFinder?.currentLocation), () => UserAnnotation()),
      ])
        .mapStyle(MapStyle.standard({ pointsOfInterest: PointOfInterestCategories.excludingAll }))
        .onAppear(() => {
          modelData.locationFinder ??= new LocationFinder();
        })
        .toolbar({ removing: ToolbarDefaultItemKind.title })
    );
  }
}
