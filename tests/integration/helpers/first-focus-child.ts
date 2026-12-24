/** Opens a window with a sidebar and a button, and reports what has the focus, and how far from
 *  the window's top. */
import {
  Button,
  launchScenes,
  List,
  NavigationSplitView,
  NavigationStack,
  ScrollView,
  Text,
  WindowGroup,
} from "tswift/SwiftUI";
import { NSApplication } from "tswift/objc/AppKit/NSApplication";
import { NSView } from "tswift/objc/AppKit/NSView";

const app = launchScenes(
  () =>
    WindowGroup({ id: "main" }, () =>
      NavigationSplitView({ sidebar: () => List(() => Text("Sidebar")) }, () =>
        NavigationStack(() => ScrollView(() => Button("Content", () => {}))),
      ),
    ).defaultSize({ width: 1200, height: 800 }),
  { silent: true },
); // in a small window, nothing has the focus
app.openWindow("main");
void app.run();
await Bun.sleep(1200);

const application = NSApplication.sharedApplication;
const shown = application.windows.objectAtIndex(0n);
const focus = shown.firstResponder!;
const name = String(focus.className?.UTF8String);
let fromTop: number | null = null;
if (name.includes("KeyViewProxy")) {
  const view = NSView.wrap(focus);
  const { x, y, width, height } = view.bounds;
  const placed = view.convertRect_toView([x, y, width, height], null);
  fromTop = shown.frame.height - (placed.y + placed.height);
}
console.log(JSON.stringify({ name, fromTop, keyboard: application.isFullKeyboardAccessEnabled }));
process.exit(0);
