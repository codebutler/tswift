/**
 * What SwiftUI keeps of TypeScript's while a window is on screen, and lets go
 * of: closures, rows, bindings, subscriptions. The collector runs throughout,
 * because a value freed too early crashes only when it does.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { PassthroughSubject } from "tswift/Combine";
import { Double, Int, Never } from "tswift/Swift";
import {
  Color,
  ColorPicker,
  List,
  NavigationSplitView,
  ScrollView,
  Text,
  TextField,
  Toggle,
  VStack,
} from "tswift/SwiftUI";
import type { NSClipView } from "tswift/objc/AppKit/NSClipView";
import type { NSView } from "tswift/objc/AppKit/NSView";
import { NSScrollView } from "tswift/objc/AppKit/NSScrollView";
import { liveActionCount } from "tswift/internal/runtime/action-callback";
import { callbackCount } from "tswift/internal/runtime/cross-thread";
import { autoreleasepool } from "tswift/objc";
import { drainReleasedCallbacks } from "tswift/internal/runtime/callback-release";
import { ForEach } from "tswift/internal/swiftui/for-each";
import { heldObjectCount } from "tswift/internal/swiftui/objects";
import { specialized } from "tswift/internal/swiftui/swift";
import { bind, liveViewCount, Observable, View } from "tswift/internal/swiftui/view";
import { mounted, type Mounted } from "../helpers/mounted";

const LONG = "long enough to be on the heap, ";
let windows: Mounted[] = [];
const show = (view: View, size?: { width: number; height: number }): Mounted => {
  const shown = mounted(view, size);
  windows.push(shown);
  return shown;
};
afterEach(() => {
  for (const w of windows) w.close();
  windows = [];
});

/** Let finalizers run, and Swift's releases arrive. */
async function collect(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    Bun.gc(true);
    await Bun.sleep(0);
    drainReleasedCallbacks();
  }
}
const held = (): number =>
  liveActionCount() + callbackCount() + heldObjectCount() + liveViewCount();

class Model extends Observable {
  rows = [0, 1, 2];
  text = "";
  on = false;
  color: Color = Color.red;
}

test("a list drawn again and again keeps what its rows are made of", () => {
  class Rows extends View {
    body() {
      return VStack(() => ForEach([1, 2, 3], (i) => Text(`${LONG}${i}`)));
    }
  }
  const window = show(new Rows());
  const first = window.drawn();
  for (let i = 0; i < 100; i++) {
    window.window.setContentSize([400 + (i % 2), 300]);
    window.window.layoutIfNeeded();
    Bun.gc(true);
  }
  window.window.setContentSize([400, 300]);
  expect(window.drawn()).toEqual(first);
});

test("rebuilding a list shows the latest rows, and lets go of the closures before", async () => {
  const model = new Model();
  const made: string[] = [];
  class Rows extends View {
    body() {
      const rows = model.rows;
      return VStack(() =>
        ForEach(rows, (i) => {
          made.push(`${rows.length}:${i}`);
          return Text(`${LONG}${i}`).onTapGesture(() => {
            model.rows = [];
          });
        }),
      );
    }
  }
  const window = show(new Rows());
  const rebuild = async (times: number): Promise<number> => {
    for (let n = 1; n <= times; n++) {
      made.length = 0;
      model.rows = Array.from({ length: 1 + (n % 4) }, (_, i) => i);
      window.settle();
      // In which order is up to SwiftUI, and depends on what ran before.
      expect([...new Set(made)].sort()).toEqual(model.rows.map((i) => `${model.rows.length}:${i}`));
      if (n % 5 === 0) Bun.gc(true);
    }
    await collect();
    return held();
  };
  const after20 = await rebuild(20);
  expect(await rebuild(40)).toBeLessThanOrEqual(after20 + 8);
}, 20_000);

test("controls bound to a model show it, through many changes", () => {
  const model = new Model();
  class Form extends View {
    body() {
      return VStack(() => [
        TextField("name", { text: bind(model, "text") }),
        Text(model.text),
        Toggle("on", { isOn: bind(model, "on") }),
        ColorPicker("color", { selection: bind(model, "color") }),
        Text("a").foregroundStyle(model.color),
      ]);
    }
  }
  const window = show(new Form());
  const before = window.drawn();
  for (let i = 1; i <= 40; i++) {
    model.text = LONG.slice(0, i % LONG.length);
    model.on = i % 2 === 1;
    model.color = i % 2 === 1 ? Color.blue : Color({ red: i / 40, green: 0, blue: 0 });
    window.settle();
    if (i % 4 === 0) Bun.gc(true);
  }
  expect(window.drawn()).not.toEqual(before);
  model.text = "";
  model.on = false;
  model.color = Color.red;
  expect(window.drawn()).toEqual(before);
});

test("a view hears what a publisher says for as long as it is on screen", async () => {
  const heard: number[] = [];
  const subject = specialized(PassthroughSubject, Int, Never)();
  class Listener extends View {
    count = this.state(0);
    body() {
      return Text(`${this.count.value}`).onReceive(subject, (n) => {
        heard.push(Number(n));
        this.count.value++;
      });
    }
  }
  // The pool is what an app's event loop has around each event.
  autoreleasepool(() => {
    const window = mounted(new Listener());
    for (const n of [1n, 2n, 3n]) {
      subject.send(n);
      window.settle();
    }
    window.close();
  });
  expect(heard).toEqual([1, 2, 3]);
  await collect();
  subject.send(4n);
  expect(heard).toEqual([1, 2, 3]);
});

describe("scrolling", () => {
  /** What scrolls in a view: the first one, and how far it is. */
  const scroller = (view: NSView): NSClipView => {
    const find = (v: NSView): NSClipView | null => {
      if (v.isKindOfClass(NSScrollView)) return NSScrollView.wrap(v).contentView;
      for (let i = 0n; i < v.subviews.count; i++) {
        const found = find(v.subviews.objectAtIndex(i));
        if (found) return found;
      }
      return null;
    };
    const found = find(view);
    if (!found) throw new Error("nothing here scrolls");
    return found;
  };

  test("a sidebar stays where it was when the detail changes", () => {
    const model = new Model();
    class Split extends View {
      body() {
        return NavigationSplitView({
          sidebar: () =>
            List(() =>
              ForEach(
                Array.from({ length: 100 }, (_, i) => i),
                (i) => Text(`row ${i}`),
              ),
            ),
          detail: () => Text(model.text),
        });
      }
    }
    const window = show(new Split(), { width: 700, height: 300 });
    scroller(window.view).scrollToPoint([0, 500]);
    window.settle();
    const at = scroller(window.view).bounds.y;
    expect(at).toBeGreaterThan(300);
    for (const text of ["one", "two", LONG]) {
      model.text = text;
      window.settle();
    }
    expect(scroller(window.view).bounds.y).toBe(at);
  });

  test("a closure is told how far", () => {
    const seen: number[] = [];
    class Long extends View {
      body() {
        return ScrollView(() =>
          Color.red.frame({ width: 100, height: 2000 }),
        ).onScrollGeometryChange({
          for: Double,
          of: (g) => g.contentOffset.y,
          action: (_, now) => {
            seen.push(Number(now));
          },
        });
      }
    }
    const window = show(new Long());
    scroller(window.view).scrollToPoint([0, 250]);
    window.settle();
    expect(seen.at(-1)).toBeCloseTo(250, 0);
  });
});
