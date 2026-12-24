/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
The app's sample collection data.
*/

import { LocalizedStringResource } from "tswift/Foundation";
import { String } from "tswift/Swift";
import { LandmarkCollection } from "@examples/landmarks/Model/LandmarkCollection";

/** A string from the LandmarkCollectionData table. */
const string = (key: string): string =>
  String({ localized: LocalizedStringResource(key, { table: "LandmarkCollectionData" }) });

/** The app's sample collections. */
export function exampleData(): LandmarkCollection[] {
  return [
    new LandmarkCollection({
      id: 1001,
      name: string("FAVORITES_NAME"),
      description: "",
      landmarkIds: [1001, 1021, 1007, 1012],
      landmarks: [],
    }),
    new LandmarkCollection({
      id: 1002,
      name: string("TOWERING_PEAKS_NAME"),
      description: string("TOWERING_PEAKS_DESCRIPTION"),
      landmarkIds: [1016, 1018, 1007, 1022],
      landmarks: [],
    }),
    new LandmarkCollection({
      id: 1003,
      name: string("2023_TRIP_NAME"),
      description: string("2023_TRIP_DESCRIPTION"),
      landmarkIds: [],
      landmarks: [],
    }),
    new LandmarkCollection({
      id: 1004,
      name: string("SWEET_DESERTS_NAME"),
      description: string("SWEET_DESERTS_DESCRIPTION"),
      landmarkIds: [1006, 1001, 1008],
      landmarks: [],
    }),
    new LandmarkCollection({
      id: 1005,
      name: string("ICY_WONDERLAND_NAME"),
      description: string("ICY_WONDERLAND_DESCRIPTION"),
      landmarkIds: [],
      landmarks: [],
    }),
  ];
}
