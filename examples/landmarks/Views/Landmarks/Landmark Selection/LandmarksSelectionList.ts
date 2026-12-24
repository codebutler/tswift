/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
A view that shows a list of landmarks, organized by continent, for selection.
*/

import {
  type Binding,
  Button,
  type DismissAction,
  ForEach,
  Image,
  List,
  NavigationStack,
  Section,
  Text,
  View,
} from "tswift/SwiftUI";
import type { Landmark } from "@examples/landmarks/Model/Landmark";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { LandmarksSelectionListItem } from "@examples/landmarks/Views/Landmarks/Landmark Selection/LandmarksSelectionListItem";

/** A view that shows a list of landmarks, organized by continent, for selection. */
export class LandmarksSelectionList extends View {
  private readonly dismissal = this.environmentValue<DismissAction>("dismiss");

  constructor(private readonly landmarks: Binding<readonly Landmark[]>) {
    super();
  }

  body() {
    const { landmarks } = this;
    const modelData = this.model(ModelData);
    const dismiss = this.dismissal.value;
    return NavigationStack(() =>
      List(() =>
        ForEach(ModelData.orderedContinents, (continent) =>
          Section({ header: Text({ verbatim: continent.name }) }, () =>
            ForEach(modelData.landmarksIn(continent), (landmark) =>
              new LandmarksSelectionListItem(landmark, landmarks).onTapGesture(() => {
                landmarks.value = landmarks.value.includes(landmark)
                  ? landmarks.value.filter((l) => l !== landmark)
                  : [...landmarks.value, landmark];
              }),
            ),
          ),
        ),
      )
        .navigationTitle("Select landmarks")
        .toolbar(() =>
          Button({ action: () => dismiss.callAsFunction() }, () =>
            Image({ systemName: "checkmark" }),
          ),
        ),
    );
  }
}
