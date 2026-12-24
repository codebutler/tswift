/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows extra information about a landmark in an inspector.
*/

import {
  Alignment,
  type Binding,
  Color,
  ContentMode,
  Font,
  ForEach,
  Form,
  GridItem,
  Group,
  HStack,
  Image,
  LabeledContent,
  LazyVGrid,
  localizedKey,
  Picker,
  Section,
  SegmentedPickerStyle,
  Spacer,
  SymbolRenderingMode,
  Text,
  TextAlignment,
  View,
  VStack,
  when,
} from "tswift/SwiftUI";
import type { Activity } from "@examples/landmarks/Model/Activity";
import type { Badge } from "@examples/landmarks/Model/Badge";
import type { BadgeProgress } from "@examples/landmarks/Model/BadgeProgress";
import { Constants } from "@examples/landmarks/Model/Constants";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { LandmarkDetailMapView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailMapView";

type Segment = "metadataAndMap" | "activities";

/** A view that shows extra information about a landmark in an inspector. */
export class LandmarkDetailInspectorView extends View {
  readonly selectedSegment = this.state<Segment>("metadataAndMap");

  constructor(
    private readonly landmark: Landmark,
    readonly inspectorIsPresented: Binding<boolean>,
  ) {
    super();
  }

  body() {
    const segment = (value: Segment): Segment => value;
    return VStack(() => [
      Picker("View Mode", { selection: this.selectedSegment }, () => [
        Text("Map (Picker)", {
          comment: "Picker element that lets people switch the content of the Inspector to 'map'.",
        }).tag(segment("metadataAndMap")),
        Text("Activities (Picker)", {
          comment:
            "Picker element that lets people switch the content of the Inspector to 'activities'.",
        }).tag(segment("activities")),
      ])
        .labelsHidden()
        .pickerStyle(SegmentedPickerStyle())
        .padding(),
      when(
        this.selectedSegment.value === "metadataAndMap",
        () => new LandmarkInspectorFormView(this.landmark),
        () => new LandmarkInspectorBadgeView(this.landmark),
      ),
    ]);
  }
}

class LandmarkInspectorFormView extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const { landmark } = this;
    const modelData = this.model(ModelData);
    return Form(() => [
      Section("Map", () =>
        new LandmarkDetailMapView(landmark, modelData.mapItemsByLandmarkId.get(landmark.id) ?? null)
          .aspectRatio(Constants.mapAspectRatio, { contentMode: ContentMode.fit })
          .cornerRadius(Constants.cornerRadius),
      ),
      Section("Metadata", () => [
        LabeledContent("Coordinates", { value: landmark.formattedCoordinates }),
        LabeledContent("Total Area", { value: landmark.formattedTotalArea }),
        LabeledContent("Elevation", { value: landmark.formattedElevation }),
        LabeledContent("Location", { value: landmark.formattedLocation }),
      ]).multilineTextAlignment(TextAlignment.trailing),
    ]);
  }
}

class LandmarkInspectorBadgeView extends View {
  constructor(private readonly landmark: Landmark) {
    super();
  }

  body() {
    const { landmark } = this;
    const { badge, badgeProgress } = landmark;
    return VStack(() => {
      if (!badge || !badgeProgress) {
        return [
          Spacer(),
          Text("There isn’t a badge for this landmark.", {
            comment: "Text that indicates the landmark doesn't have a badge.",
          }),
          Spacer(),
        ];
      }
      const columns = [
        GridItem(GridItem.Size.flexible(), { alignment: Alignment.leading }),
        GridItem(GridItem.Size.fixed(Constants.badgeProgressViewWidth)),
      ];
      return Form(() => [
        Section(() =>
          LazyVGrid({ columns, spacing: Constants.standardPadding }, () =>
            ForEach(badgeProgress.activities, (activity) => [
              Text(activity.description),
              new BadgeProgressView(activity, badgeProgress),
            ]),
          ),
        ),
        when(badgeProgress.earned, () =>
          Section(() =>
            VStack(() => [
              HStack(() => [Spacer(), new EarnedBadgeView(badge), Spacer()]),
              Text(localizedKey`You earned the ${landmark.name} badge!`, {
                comment: "Text that indicates you earned a badge for a landmark.",
              }).multilineTextAlignment(TextAlignment.center),
            ]),
          ),
        ),
      ]);
    });
  }
}

class EarnedBadgeView extends View {
  readonly #badge: Badge;

  constructor(badge: Badge) {
    super();
    this.#badge = badge;
  }

  body() {
    const badge = this.#badge;
    return (
      Image({ systemName: badge.symbolName })
        .foregroundStyle(Color.white)
        .font(Font.system({ size: badge.fontSize({ forEarnedView: true }) }))
        .fontWeight(Font.Weight.medium)
        .frame({ width: Constants.earnedBadgeSize, height: Constants.earnedBadgeSize })
        .background(() =>
          Image({ systemName: "hexagon.fill" })
            .foregroundStyle(badge.badgeColor)
            .font(Font.system({ size: Constants.earnedHexagonSize }))
            .frame({ width: Constants.earnedBadgeSize, height: Constants.earnedBadgeSize }),
        )
        .padding(Constants.badgeImagePadding)
    );
  }
}

class BadgeProgressView extends View {
  constructor(
    private readonly activity: Activity,
    private readonly badgeProgress: BadgeProgress,
  ) {
    super();
  }

  body() {
    const { activity, badgeProgress } = this;
    return Group(() =>
      when(
        badgeProgress.isCompleted(activity),
        () =>
          Image({ systemName: "checkmark.circle.fill" })
            .symbolRenderingMode(SymbolRenderingMode.palette)
            .foregroundStyle(Color.white, Color.indigo)
            .font(Font.title),
        () =>
          Image({ systemName: "circle" })
            .symbolRenderingMode(SymbolRenderingMode.palette)
            .foregroundStyle(Color.gray)
            .font(Font.title),
      ),
    ).onTapGesture(() => {
      if (badgeProgress.isCompleted(activity)) badgeProgress.remove(activity);
      else badgeProgress.add(activity);
    });
  }
}
