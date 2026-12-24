/** Preloaded into an example: says when its window has something in it, and quits. */
import { NSApplication } from "tswift/objc/AppKit/NSApplication";

void (async () => {
  const app = NSApplication.sharedApplication;
  const deadline = Date.now() + 15_000;
  const contents = (): number => {
    const { windows } = app;
    for (let i = 0n; i < windows.count; i++) {
      const window = windows.objectAtIndex(i);
      if (!window.isVisible || !window.canBecomeMainWindow) continue;
      // A view of the example's own that draws itself has none in it.
      const views = Number(window.contentView?.subviews.count ?? 0n);
      const items = Number(window.toolbar?.items.count ?? 0n);
      if (views + items > 0) return views + items;
    }
    return 0;
  };
  // The window server takes a moment to say what the policy is: 2 until then.
  const policy = (): number => Number(app.activationPolicy());
  while ((contents() === 0 || policy() === 2) && Date.now() < deadline) await Bun.sleep(20);
  console.log(JSON.stringify({ policy: policy(), contents: contents() > 0 }));
  process.exit(0);
})();
