/**
 * SwiftUI scenes from TypeScript.
 *
 * A Swift app declares `@main struct MyApp: App { var body: some Scene }`, and
 * SwiftUI makes the windows. A Bun process has no `@main`, but SwiftUI gives
 * AppKit apps the same machinery: `NSHostingSceneRepresentation` holds a
 * scene, and `NSApplication.addSceneRepresentation(_:)` installs it. The
 * windows are SwiftUI's own, so toolbars, titles, sizing and search fields
 * behave as they do in a Swift app. An NSWindow around an NSHostingView does
 * not get any of that.
 *
 * A scene installed this way does not open a window by itself, so callers
 * open one by id. `BSScene` in `trampoline/swiftui_adapters.swift` does that
 * from inside SwiftUI, which is where a Swift app's windows open.
 */
import { type App, appear, type LaunchOptions, runEvents, startApplication } from "./application";
import { NSApplication } from "../generated/objc/AppKit/NSApplication";
import { noteTimers } from "./runtime/bun-loop";
import { adapters } from "./swiftui/adapters";
import { type SwiftValue, type SwiftValueHolder, toSwiftValue } from "./value";

export interface SceneApp extends App {
  /** Open a window of the `WindowGroup` with this id, in SwiftUI's next update.
   *  A `Window` scene does not open this way, in a Swift program either. */
  openWindow(id: string): void;
}

/** Install a scene in NSApplication and finish launching. */
export function launchScenes(
  scene: () => SwiftValue | SwiftValueHolder,
  options: LaunchOptions = {},
): SceneApp {
  const silent = appear(options);

  const content = toSwiftValue(scene());
  const requests = adapters().bs_ui_scene_install(content.ptr, content.metadata) as bigint;
  if (requests === 0n)
    throw new TypeError(`launchScenes needs a Scene, and ${content.typeName} is not one`);
  startApplication();
  noteTimers();

  return {
    run: () => runEvents(),
    openWindow(id) {
      adapters().bs_ui_scene_open_window(requests, Buffer.from(`${id}\0`));
      if (!silent) NSApplication.sharedApplication.activateIgnoringOtherApps(true);
    },
  };
}
