/**
 * Views, state and models written in TypeScript, driven by SwiftUI itself.
 *
 * Every test mounts a real NSHostingView, so `body` runs because SwiftUI asked
 * for it and not because we did.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { runMainLoopUntilIdle } from "tswift/internal/application";
import { hostingView } from "tswift/internal/swiftui/hosting-view";
import { type Binding, Observable, View, liveViewCount } from "tswift/internal/swiftui/view";
import { CGSize } from "tswift/__C";
import {
  Button,
  Color,
  DisclosureGroup,
  EmptyView,
  Font,
  Label,
  LazyVStack,
  List,
  ScrollView,
  Text,
  VStack,
} from "tswift/SwiftUI";
import { liveActionCount } from "tswift/internal/runtime/action-callback";
import { drainReleasedCallbacks } from "tswift/internal/runtime/callback-release";
import { objc } from "tswift/objc";
import { ForEach } from "tswift/internal/swiftui/for-each";
import type { SwiftValueHolder } from "tswift/internal/value";

interface Window {
  contentView: object | null;
  orderFrontRegardless(): void;
  orderOut_(sender: null): void;
  layoutIfNeeded(): void;
  setContentSize_(size: { width: number; height: number }): void;
}
const windows: Window[] = [];

/** Mount in an off-screen window and let SwiftUI settle. */
function mount(view: SwiftValueHolder): { size(): { width: number; height: number } } {
  objc.import("AppKit");
  const host = hostingView(view);
  const window = objc.NSWindow.alloc()
    .initWithContentRect_styleMask_backing_defer_(
      { x: 0, y: 0, width: 400, height: 300 },
      0,
      2,
      false,
    ) as unknown as Window;
  window.contentView = host;
  windows.push(window);
  settle();
  return { size: () => host.fittingSize };
}

function settle(): void {
  for (let i = 0; i < 5; i++) runMainLoopUntilIdle(50);
  for (const w of windows) w.layoutIfNeeded();
}

afterEach(() => {
  for (const w of windows.splice(0)) w.contentView = null;
  settle();
});

class Model extends Observable {
  title = "one";
  unread = "x";
  items: { name: string }[] = [{ name: "a" }];
}

describe("a View written in TypeScript", () => {
  test("body runs when SwiftUI asks, not when the view is built", () => {
    let bodies = 0;
    class Lazy extends View {
      body() {
        bodies++;
        return Text({ verbatim: "hello" });
      }
    }
    const view = new Lazy();
    void view._swiftValue;
    expect(bodies).toBe(0);
    expect(mount(view).size().width).toBeGreaterThan(10);
    expect(bodies).toBeGreaterThan(0);
  });

  test("re-runs body for a property it read, and only for that one", () => {
    const model = new Model();
    const seen: string[] = [];
    class Title extends View {
      body() {
        seen.push(model.title);
        return Text({ verbatim: model.title });
      }
    }
    const host = mount(new Title());
    const before = host.size().width;
    const count = seen.length;

    model.unread = "y";
    settle();
    expect(seen.length).toBe(count);

    model.title = "a much longer title";
    settle();
    expect(seen.at(-1)).toBe("a much longer title");
    expect(host.size().width).toBeGreaterThan(before);
  });

  test("assigning an equal value re-runs nothing", () => {
    class Values extends Observable {
      name = "one";
      size = { width: 1, height: 2 };
      list = [1, 2];
      color = Color.red;
      object: object = new Date(0);
    }
    const values = new Values();
    let bodies = 0;
    const shown: Reader[] = [];
    class Reader extends View {
      count = this.state(0);
      body() {
        bodies++;
        shown.push(this);
        return Text({
          verbatim: [
            values.name,
            values.size.width,
            values.list,
            values.object,
            this.count.value,
          ].join(),
        }).foregroundStyle(values.color);
      }
    }
    mount(new Reader());
    const count = bodies;

    values.name = "one";
    values.size = { width: 1, height: 2 };
    values.list = [1, 2];
    values.color = Color.red;
    shown.at(-1)!.count.value = 0;
    settle();
    expect(bodies).toBe(count);

    for (const change of [
      () => {
        values.size = { width: 1, height: 3 };
      },
      () => {
        values.list = [1, 2, 3];
      },
      () => {
        values.color = Color.blue;
      },
      // An object of a class is what it is, not what it holds.
      () => {
        values.object = new Date(0);
      },
      () => {
        shown.at(-1)!.count.value = 1;
      },
    ]) {
      const before = bodies;
      change();
      settle();
      expect(bodies, String(change)).toBeGreaterThan(before);
    }
  });

  test("a view its parent makes again the same does not run again", () => {
    const model = new Model();
    const runs: string[] = [];
    class Child extends View {
      count = this.state(0);
      constructor(
        readonly name: string,
        readonly size: { width: number },
        readonly parent: Binding<number>,
      ) {
        super();
      }
      body() {
        runs.push(this.name);
        return Text({ verbatim: this.name });
      }
    }
    // Private fields cannot be read from outside, so nothing says they are equal.
    class Secret extends View {
      readonly #name: string;
      constructor(name: string) {
        super();
        this.#name = name;
      }
      body() {
        runs.push(this.#name);
        return Text({ verbatim: this.#name });
      }
    }
    class Parent extends View {
      count = this.state(0);
      body() {
        return VStack(() => [
          Text({ verbatim: model.title }),
          new Child("same", { width: 1 }, this.count),
          new Child(model.title, { width: 1 }, this.count),
          new Child("resized", { width: model.title.length }, this.count),
          new Secret(`secret ${model.title}`),
        ]);
      }
    }
    mount(new Parent());
    runs.length = 0;
    model.title = "another";
    settle();
    expect([...new Set(runs)].sort()).toEqual(["another", "resized", "secret another"]);
  });

  test("a model holds any value, not only scalars", () => {
    const model = new Model();
    let names: string[] = [];
    class Names extends View {
      body() {
        names = model.items.map((i) => i.name);
        return Text({ verbatim: names.join() });
      }
    }
    mount(new Names());
    model.items = [...model.items, { name: "b" }];
    settle();
    expect(names).toEqual(["a", "b"]);
  });

  test("state survives the parent rebuilding the view", () => {
    const model = new Model();
    const shown: Child[] = [];
    const seen: number[] = [];
    class Child extends View {
      count = this.state(0);
      body() {
        shown.push(this);
        seen.push(this.count.value);
        return Text({ verbatim: String(this.count.value) });
      }
    }
    class Parent extends View {
      body() {
        return VStack(() => [Text({ verbatim: model.title }), new Child()]);
      }
    }
    mount(new Parent());
    shown.at(-1)!.count.value = 7;
    settle();
    expect(seen.at(-1)).toBe(7);
    model.title = "changed";
    settle();
    expect(seen.at(-1)).toBe(7);
  });

  // As with `$expanded`: only what uses the binding depends on the state.
  test("state passed on as a binding updates what uses it, and does not run the body again", () => {
    let bodies = 0;
    const shown: Holder[] = [];
    class Holder extends View {
      readonly expanded = this.state(false);
      body() {
        bodies++;
        shown.push(this);
        return DisclosureGroup("Title", { isExpanded: this.expanded }, () =>
          Text({ verbatim: "inside" }).frame({ height: 100 }),
        );
      }
    }
    const view = mount(new Holder().frame({ width: 200 }));
    const closed = view.size().height;
    shown.at(-1)!.expanded.value = true;
    settle();
    expect(view.size().height).toBeGreaterThan(closed + 90);
    shown.at(-1)!.expanded.value = false;
    settle();
    expect(view.size().height).toBe(closed);
    expect(bodies).toBe(1);
  });

  test("state outlives the view on screen while something can still use it", async () => {
    const shown: Child[] = [];
    class Child extends View {
      count = this.state(1);
      body() {
        shown.push(this);
        return Text({ verbatim: `${this.count.value}` });
      }
    }
    class Parent extends View {
      body() {
        return model.title === "one" ? new Child() : EmptyView();
      }
    }
    const model = new Model();
    mount(new Parent());
    const { count } = shown.at(-1)!;
    model.title = "two";
    settle();
    await Bun.sleep(0);
    count.value = 2;
    expect(count.value).toBe(2);
  });

  test("an environment object reaches a descendant", () => {
    const model = new Model();
    let title = "";
    class Reader extends View {
      body() {
        title = this.model(Model).title;
        return Text({ verbatim: title });
      }
    }
    class Middle extends View {
      body() {
        return VStack(() => [Text({ verbatim: "-" }), new Reader()]);
      }
    }
    mount(new Middle().environment(model));
    expect(title).toBe("one");
    model.title = "two";
    settle();
    expect(title).toBe("two");
  });

  test("another part of the environment changing does not re-run a view that reads a model", () => {
    const model = new Model();
    let bodies = 0;
    class Child extends View {
      body() {
        bodies++;
        return Text({ verbatim: this.model(Model).unread });
      }
    }
    class Middle extends View {
      body() {
        return new Child();
      }
    }
    class Parent extends View {
      body() {
        return (
          VStack(() => new Middle())
            .environment(model)
            .font(model.title === "one" ? Font.body : Font.title)
        );
      }
    }
    mount(new Parent());
    const count = bodies;
    model.title = "two";
    settle();
    expect(bodies).toBe(count);
  });

  // As with @Environment(\.lineLimit), whose body need not mention it.
  test("a view runs again when a value it declares from the environment changes, and for no other", () => {
    const model = new Model();
    const seen: unknown[] = [];
    let quiet = 0;
    class Reader extends View {
      readonly limit = this.environmentValue<number | null>("lineLimit");
      body() {
        seen.push(this.limit.value);
        return Text({ verbatim: "a" });
      }
    }
    class Quiet extends View {
      readonly limit = this.environmentValue<number | null>("lineLimit");
      body() {
        quiet++;
        return Text({ verbatim: "a" });
      }
    }
    class Middle extends View {
      body() {
        return VStack(() => [new Reader(), new Quiet()]);
      }
    }
    class Parent extends View {
      body() {
        return (
          VStack(() => new Middle())
            .lineLimit(model.title === "one" ? 1n : 2n)
            .font(model.unread === "x" ? Font.title : Font.body)
        );
      }
    }
    mount(new Parent());
    expect(Number(seen.at(-1))).toBe(1);
    const before = quiet;
    model.title = "two";
    settle();
    expect(Number(seen.at(-1))).toBe(2);
    expect(quiet).toBe(before + 1);
    const reads = seen.length;
    model.unread = "y";
    settle();
    expect([seen.length, quiet]).toEqual([reads, before + 1]);
  });

  test("a C struct reaches a closure as a plain object", () => {
    const sizes: unknown[] = [];
    class Measured extends View {
      body() {
        return Text({ verbatim: "x" });
      }
    }
    mount(
      new Measured()
        .frame({ width: 40, height: 30 })
        .onGeometryChange({
          for: CGSize,
          of: (g) => g.size,
          action: (size) => {
            sizes.push(size);
          },
        }),
    );
    expect(sizes.at(-1)).toEqual({ width: 40, height: 30 });
  });

  test("a view takes modifiers, before and after another modifier", () => {
    class Plain extends View {
      body() {
        return Text({ verbatim: "x" });
      }
    }
    const width = (v: SwiftValueHolder): number => mount(v).size().width;
    const bare = width(new Plain());
    expect(width(new Plain().padding(10))).toBe(bare + 20);
    expect(
      width(
        new Plain()
          .padding(10)
          .padding(5),
      ),
    ).toBe(bare + 30);
  });

  test("a throwing body reports its error and leaves an empty view", () => {
    class Broken extends View {
      body(): SwiftValueHolder {
        throw new Error("no body today");
      }
    }
    expect(mount(new Broken()).size()).toEqual(mount(EmptyView()).size());
  });

  test("a container keeps its own reference to its content", async () => {
    // Long enough to be on the heap, so a missing reference shows.
    const text = (): Text => Text({ verbatim: "text that is longer than fifteen bytes" });
    const model = new Model();
    class Nested extends View {
      body() {
        return VStack(() => [
          Text({ verbatim: model.title }),
          List(text),
          ScrollView({ showsIndicators: false }, text),
          Button({ action: () => {}, label: text }),
          Label({ title: text, icon: text }),
        ]);
      }
    }
    const host = mount(new Nested());
    for (let i = 0; i < 40; i++) {
      model.title = `title ${i}`;
      settle();
      Bun.gc(true);
      await Bun.sleep(1);
    }
    expect(host.size().width).toBeGreaterThan(0);
  });

  test("a closure SwiftUI calls after body returned still works", async () => {
    let calls = 0;
    let appeared = 0;
    class Rows extends View {
      body() {
        const row = (): SwiftValueHolder => {
          calls++;
          return Text({ verbatim: `row ${calls}, longer than fifteen bytes` }).onAppear(() => {
            appeared++;
          });
        };
        return ScrollView({ showsIndicators: false }, () =>
          LazyVStack(() =>
            ForEach(
              Array.from({ length: 1000 }, (_, i) => i),
              { id: (i) => i },
              row,
            ),
          ),
        );
      }
    }
    const host = mount(new Rows());
    windows
      .at(-1)!
      .orderFrontRegardless(); // onAppear waits for a visible window
    settle();
    await Bun.sleep(20);
    settle();
    const visible = calls;
    expect(visible).toBeGreaterThan(0);
    expect(visible).toBeLessThan(500);
    for (let i = 0; i < 5; i++) {
      Bun.gc(true);
      await Bun.sleep(1);
      settle();
      drainReleasedCallbacks();
    }
    const before = calls;
    const appearedBefore = appeared;
    expect(appearedBefore).toBeGreaterThan(0);
    // A taller window shows rows the lazy stack has not asked for yet.
    for (let i = 1; i <= 5; i++) {
      windows
        .at(-1)!
        .setContentSize_({ width: 400, height: 300 + i * 100 });
      settle();
      Bun.gc(true);
      await Bun.sleep(1);
    }
    settle();
    expect(calls).toBeGreaterThan(before);
    expect(appeared).toBeGreaterThan(appearedBefore);
    expect(host.size()).toBeDefined();
  });

  test("actions of replaced views are let go without anyone asking", async () => {
    const model = new Model();
    class Actions extends View {
      body() {
        return VStack(() => [
          Button({ action: () => {}, label: () => Text({ verbatim: model.title }) }),
          Text({ verbatim: "x" }).onAppear(() => {}),
        ]);
      }
    }
    mount(new Actions());
    const live = liveActionCount();
    for (let i = 0; i < 40; i++) {
      model.title = `title ${i}`;
      settle();
      Bun.gc(true);
      await Bun.sleep(1);
    }
    expect(liveActionCount()).toBeLessThan(live + 20);
  });

  test("views a body replaced are let go", async () => {
    const model = new Model();
    let children = 0;
    class Brief extends View {
      body() {
        return Text({ verbatim: model.title });
      }
    }
    class Parent extends View {
      body() {
        children++;
        return VStack(() => [Text({ verbatim: model.title }), new Brief()]);
      }
    }
    mount(new Parent());
    const start = liveViewCount();
    for (let i = 0; i < 40; i++) {
      model.title = `title ${i}`;
      settle();
    }
    expect(children).toBeGreaterThan(40);
    // Finalizers run between turns of the event loop.
    for (let i = 0; i < 5; i++) {
      Bun.gc(true);
      await Bun.sleep(1);
      settle();
      drainReleasedCallbacks();
    }
    expect(liveViewCount() - start).toBeLessThan(10);
  });
});
