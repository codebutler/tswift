/** Preloaded into the Landmarks app: opens a landmark and reports what came of it. */
import { NSApplication } from "tswift/objc/AppKit/NSApplication";
import { ModelData } from "@examples/landmarks/Model/ModelData";
import { LandmarkDetailView } from "@examples/landmarks/Views/Landmarks/Landmark Detail/LandmarkDetailView";
import { View } from "tswift/internal/swiftui/view";

let model: ModelData | undefined;
let opened: number | undefined;
const evaluate = View.prototype.evaluate;
View.prototype.evaluate = function (this: View) {
  model ??= this.model(ModelData);
  if (this instanceof LandmarkDetailView) opened = this.landmark.id;
  return evaluate.call(this);
};

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!done() && Date.now() < deadline) await Bun.sleep(20);
}

void (async () => {
  await until(() => model !== undefined && model.windowSize.width > 0);
  const landmark = model?.landmarks.find(({ id }) => id === 1016);
  if (model && landmark) {
    model.path.append(landmark);
  }
  await until(() => opened !== undefined);
  const app = NSApplication.sharedApplication;
  console.log(
    JSON.stringify({
      policy: Number(app.activationPolicy()),
      windows: Number(app.windows.count),
      measured: (model?.windowSize.width ?? 0) > 0,
      opened,
    }),
  );
  process.exit(0);
})();
