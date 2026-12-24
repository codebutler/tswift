/*
See the LICENSE.txt file for this sample's licensing information.

Abstract:
The main app declaration.
*/

import { CGSize } from "tswift/__C";
import { launchScenes, WindowGroup } from "tswift/SwiftUI";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { LandmarksSplitView } from "@examples/landmarks/Views/Landmarks Split View/LandmarksSplitView";

const modelData = new ModelData();

const app = launchScenes(() =>
  WindowGroup({ id: "main" }, () =>
    new LandmarksSplitView()
      .environment(modelData)
      .frame({ minWidth: 375, minHeight: 375 })
      // Measures the size of the window, and updates `windowSize`.
      .onGeometryChange({
        for: CGSize,
        of: (geometry) => geometry.size,
        action: (size) => {
          modelData.windowSize = size;
        },
      }),
  ),
);

app.openWindow("main");
await app.run();
