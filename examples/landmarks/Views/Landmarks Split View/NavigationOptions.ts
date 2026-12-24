/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
An enumeration of navigation options in the app.
*/

import { LocalizedStringResource } from "tswift/Foundation";
import { type View } from "tswift/SwiftUI";
import { CollectionsView } from "@examples/landmarks/Views/Collections/Collections/CollectionsView";
import { LandmarksView } from "@examples/landmarks/Views/Landmarks/Landmarks View/LandmarksView";
import { MapView } from "@examples/landmarks/Views/Map/MapView";

/** The pages of the app. */
export class NavigationOptions {
  /** The app's landmarks, organized by continent. */
  static readonly landmarks = new NavigationOptions(
    "Landmarks",
    "building.columns",
    "Title for the Landmarks tab, shown in the sidebar.",
    () => new LandmarksView(),
  );
  /** The app's landmarks on a map. */
  static readonly map = new NavigationOptions(
    "Map",
    "map",
    "Title for the Map tab, shown in the sidebar.",
    () => new MapView(),
  );
  /** A person's favorite landmarks and other custom landmark collections. */
  static readonly collections = new NavigationOptions(
    "Collections",
    "book.closed",
    "Title for the Collections tab, shown in the sidebar.",
    () => new CollectionsView(),
  );

  static readonly mainPages = [
    NavigationOptions.landmarks,
    NavigationOptions.map,
    NavigationOptions.collections,
  ];

  readonly name: LocalizedStringResource;

  private constructor(
    readonly id: string,
    readonly symbolName: string,
    comment: string,
    /** The view to show for the option. */
    readonly viewForPage: () => View,
  ) {
    this.name = LocalizedStringResource(id, { comment });
  }
}
