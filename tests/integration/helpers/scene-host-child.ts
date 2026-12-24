/** Opens a SwiftUI WindowGroup from TypeScript and reports the window it got. */
import { launchScenes, Text, WindowGroup } from "tswift/SwiftUI";
import { NSApplication } from "tswift/objc/AppKit/NSApplication";
import { pumpEvents } from "tswift/internal/application";

const app = launchScenes(
  () => WindowGroup({ id: "main" }, () => Text({ verbatim: "hosted by a scene" })),
  { silent: true },
);
app.openWindow("main");

const nsApp = NSApplication.sharedApplication;
const deadline = Date.now() + 8000;
let count = 0;
while (count === 0 && Date.now() < deadline) {
  pumpEvents();
  count = Number(nsApp.windows.count);
  await Bun.sleep(10);
}
const window = nsApp.windows.objectAtIndex(0n);
console.log(
  JSON.stringify({ count, className: window.className!.UTF8String, frame: window.frame }),
);
process.exit(0);
