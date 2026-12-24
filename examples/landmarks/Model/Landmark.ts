/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A structure that defines the properties of a landmark.
*/

import type { LocalizedStringResource, Measurement } from "tswift/Foundation";
import type { CLLocationCoordinate2D, MKCoordinateRegion } from "tswift/__C";
import { String } from "tswift/Swift";
import { asSwift } from "tswift";
import { Image, localized, SharePreview } from "tswift/SwiftUI";
import { NSUnitArea } from "tswift/objc/Foundation/NSUnitArea";
import type { Badge } from "@examples/landmarks/Model/Badge";
import type { BadgeProgress } from "@examples/landmarks/Model/BadgeProgress";
import { type Elevation, formatted } from "@examples/landmarks/Model/Elevation";

export interface LandmarkProperties {
  readonly id: number;
  readonly name: LocalizedStringResource;
  readonly continent: string;
  readonly description: LocalizedStringResource;
  readonly latitude: number;
  readonly longitude: number;
  readonly span: number;
  readonly placeID?: string;
  readonly totalArea?: Measurement;
  readonly elevation?: Elevation;
  readonly location?: LocalizedStringResource;
  readonly badge?: Badge;
  readonly badgeProgress?: BadgeProgress;
}

export class Landmark implements LandmarkProperties {
  readonly id: number;
  readonly name: LocalizedStringResource;
  readonly continent: string;
  readonly description: LocalizedStringResource;
  readonly latitude: number;
  readonly longitude: number;
  readonly span: number;
  readonly placeID?: string;
  readonly totalArea?: Measurement;
  readonly elevation?: Elevation;
  readonly location?: LocalizedStringResource;
  readonly badge?: Badge;
  readonly badgeProgress?: BadgeProgress;

  constructor(properties: LandmarkProperties) {
    this.id = properties.id;
    this.name = properties.name;
    this.continent = properties.continent;
    this.description = properties.description;
    this.latitude = properties.latitude;
    this.longitude = properties.longitude;
    this.span = properties.span;
    this.placeID = properties.placeID;
    this.totalArea = properties.totalArea;
    this.elevation = properties.elevation;
    this.location = properties.location;
    this.badge = properties.badge;
    this.badgeProgress = properties.badgeProgress;
  }

  get backgroundImageName(): string {
    return `${this.id}`;
  }

  get thumbnailImageName(): string {
    return `${this.id}-thumb`;
  }

  get locationCoordinate(): CLLocationCoordinate2D {
    return { latitude: this.latitude, longitude: this.longitude };
  }

  get formattedCoordinates(): string {
    return String({
      localized: localized`${asSwift(this.latitude).formatted()}\n${asSwift(this.longitude).formatted()}`,
      comment: "The coordinates of a landmark, consisting of the latitude and longitude",
    });
  }

  get formattedTotalArea(): string {
    return this.totalArea ? formatted(this.totalArea, NSUnitArea) : "";
  }

  get formattedElevation(): string {
    const { elevation } = this;
    if (!elevation) return "";
    switch (elevation.kind) {
      case "fixed":
        return formatted(elevation.elevation);
      case "openRange":
        return String({
          localized: localized`up to ${formatted(elevation.high)}`,
          comment:
            "The elevation range of a landmark, where only the upper bound is specified (such as '300 m')",
        });
      case "closedRange":
        return String({
          localized: localized`${asSwift(elevation.low.value).formatted()}–${formatted(elevation.high)}`,
          comment:
            "The elevation range of a landmark, where both bounds are specified (such as '100–300 m')",
        });
    }
  }

  get formattedLocation(): string {
    return this.location ? String({ localized: this.location }) : "";
  }

  get coordinateRegion(): MKCoordinateRegion {
    return {
      center: this.locationCoordinate,
      span: { latitudeDelta: this.span, longitudeDelta: this.span },
    };
  }

  /** What dragging or sharing a landmark hands over: Swift's
   *  `ProxyRepresentation { Image($0.thumbnailImageName) }`. */
  get transferable(): Image {
    return Image(this.thumbnailImageName);
  }

  get sharePreview(): SharePreview {
    return SharePreview(this.name, { icon: Image(this.thumbnailImageName) });
  }
}
