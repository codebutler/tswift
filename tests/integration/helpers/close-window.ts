/** Preloaded into an app: closes its window as its red button does, and exits
 *  with 3 if the app is still there after that. */
import { NSApplication } from "tswift/objc/AppKit";

void (async () => {
  const { sharedApplication: app } = NSApplication;
  const deadline = Date.now() + 15_000;
  while (!app.mainWindow && !visible() && Date.now() < deadline) await Bun.sleep(20);
  (app.mainWindow ?? visible())?.performClose(null);
  await Bun.sleep(5_000);
  process.exit(3);

  function visible() {
    for (let i = 0n; i < app.windows.count; i++) {
      const window = app.windows.objectAtIndex(i);
      if (window.isVisible && window.canBecomeMainWindow) return window;
    }
    return null;
  }
})();
