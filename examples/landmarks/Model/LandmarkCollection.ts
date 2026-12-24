/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A structure that defines a collection of landmarks that a person defines.
*/

import {
  type Binding,
  Color,
  ContentMode,
  GeometryReader,
  Grid,
  GridRow,
  Image,
  Observable,
  RoundedRectangle,
  type View,
} from "tswift/SwiftUI";
import { NSColor } from "tswift/objc/AppKit/NSColor";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";

const thumbnail = (landmark: Landmark): View =>
  Image(landmark.thumbnailImageName)
    .resizable()
    .aspectRatio(1, { contentMode: ContentMode.fit });

/** A collection of landmarks. Two with the same `id` are the same one. */
export class LandmarkCollection extends Observable {
  readonly id: number;
  name: string;
  description: string;
  landmarkIds: readonly number[];
  landmarks: readonly Landmark[];

  constructor(properties: {
    id: number;
    name: string;
    description: string;
    landmarkIds: readonly number[];
    landmarks: readonly Landmark[];
  }) {
    super();
    this.id = properties.id;
    this.name = properties.name;
    this.description = properties.description;
    this.landmarkIds = properties.landmarkIds;
    this.landmarks = properties.landmarks;
  }

  get isFavoritesCollection(): boolean {
    return this.id === 1001;
  }

  get backgroundColor(): Color {
    return Color({ nsColor: NSColor.secondarySystemFillColor });
  }

  /** One thumbnail, a grid of four, or a book when there are none. */
  imageForListItem(): View {
    const [first, second, third, fourth] = this.landmarks;
    if (first && second && third && fourth) {
      return Grid({ horizontalSpacing: 0, verticalSpacing: 0 }, () => [
        GridRow(() => [thumbnail(first), thumbnail(second)]),
        GridRow(() => [thumbnail(third), thumbnail(fourth)]),
      ]).cornerRadius(Constants.collectionGridItemCornerRadius);
    }
    if (first) return thumbnail(first);
    return (
      RoundedRectangle({ cornerRadius: 8 })
        .fill(this.backgroundColor)
        .aspectRatio(1, { contentMode: ContentMode.fit })
        .overlay(() =>
          GeometryReader((geometry) =>
            Image({ systemName: "book.closed" })
              .resizable()
              .scaledToFit()
              .frame({ width: geometry.size.width / 2, height: geometry.size.height / 2 })
              .offset({ x: geometry.size.width / 4, y: geometry.size.height / 4 })
              .foregroundColor(Color({ nsColor: NSColor.secondaryLabelColor }).opacity(0.3)),
          ),
        )
    );
  }

  /** Whether the collection has a landmark, to read and to change. */
  contains(landmark: Landmark): Binding<boolean> {
    const isMember = (): boolean => this.landmarks.includes(landmark);
    const change = (join: boolean): void => {
      if (join !== isMember())
        this.landmarks = join
          ? [...this.landmarks, landmark]
          : this.landmarks.filter((l) => l !== landmark);
    };
    return {
      get value() {
        return isMember();
      },
      set value(join) {
        change(join);
      },
    };
  }
}
