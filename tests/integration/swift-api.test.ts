/**
 * The generated API end to end, written as an app would write it: what this
 * file type-checks is as much the test as what it asserts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { CGSize } from "tswift/__C";
import {
  Button,
  Color,
  Edge,
  Font,
  Label,
  List,
  NavigationLink,
  NavigationPath,
  NavigationSplitView,
  NavigationStack,
  Text,
  VStack,
  ZStack,
} from "tswift/SwiftUI";
import { runMainLoopUntilIdle } from "tswift/internal/application";
import { hostingView } from "tswift/internal/swiftui/hosting-view";
import { objc } from "tswift/objc";
import { ForEach } from "tswift/internal/swiftui/for-each";
import { bind, Observable, View, ViewModifier } from "tswift/internal/swiftui/view";
import type * as SwiftUI from "tswift/SwiftUI";

class Item {
  constructor(
    readonly id: number,
    readonly name: string,
  ) {}
}

class Model extends Observable {
  path = NavigationPath();
  search = "";
  size = { width: 0, height: 0 };
  readonly items = [new Item(1, "One"), new Item(2, "Two")];
}

const log: string[] = [];

class Badge extends ViewModifier {
  on = this.state(false);
  body(content: SwiftUI.View) {
    return ZStack(() => [content, this.on.value && Text("on")]);
  }
}

class Detail extends View {
  isSearching = this.environmentValue<boolean>("isSearching");
  body() {
    const model = this.model(Model);
    log.push(`searching ${this.isSearching.value}`);
    return (
      List(() => [
        ForEach(model.items, (item) =>
          NavigationLink({ value: item }, () =>
            Text(item.name)
              .padding(4)
              .onAppear(() => {
                log.push(`row ${item.name}`);
              }),
          ),
        ),
      ])
        .navigationDestination({ for: Item }, (item) => {
          log.push(`shown ${item.name}`);
          return Text(`Item ${item.name}`).font(Font.largeTitle);
        })
        .navigationTitle("Items")
    );
  }
}

class Root extends View {
  body() {
    const model = this.model(Model);
    return NavigationSplitView(
      {
        sidebar: () => List(() => [Label("Map", { systemImage: "map" })]).frame({ minWidth: 150 }),
      },
      () =>
        NavigationStack({ path: bind(model, "path") }, () => new Detail()).modifier(new Badge()),
    ).searchable({ text: bind(model, "search"), prompt: "Search" });
  }
}

interface Window {
  contentView: object | null;
  orderFrontRegardless(): void;
}
let shown: Window | null = null;
function show(view: SwiftUI.View): void {
  objc.import("AppKit");
  const host = hostingView(view);
  shown = objc.NSWindow.alloc()
    .initWithContentRect_styleMask_backing_defer_(
      { x: 0, y: 0, width: 700, height: 500 },
      1,
      2,
      false,
    ) as unknown as Window;
  shown.contentView = host;
  shown.orderFrontRegardless();
  settle();
}
const settle = (): void => {
  for (let i = 0; i < 6; i++) runMainLoopUntilIdle(50);
};
afterEach(() => {
  if (shown) shown.contentView = null;
  settle();
  log.length = 0;
});

describe("the generated API", () => {
  test("a navigation app with a model, a path and a modifier", () => {
    const model = new Model();
    show(
      new Root()
        .environment(model)
        .onGeometryChange({
          for: CGSize,
          of: (g) => g.size,
          action: (size) => {
            model.size = size;
          },
        }),
    );
    expect(model.size.width).toBe(700);
    expect(log).toContain("searching false");
    expect(log).toContain("row Two");
    model.path.append(model.items[1]!);
    settle();
    expect(log).toContain("shown Two");
    expect(Number(model.path.count)).toBe(1);
  });

  test("static members, option sets, optional arguments and trailing closures", () => {
    let taps = 0;
    show(
      VStack({ spacing: 2 }, () => [
        Text("a")
          .foregroundStyle(Color.red)
          .padding(Edge.Set.leading, 3),
        Button(
          {
            action: () => {
              taps++;
            },
          },
          () => Text("b"),
        ),
        Button("c", () => {
          taps++;
        }),
      ]),
    );
    expect(taps).toBe(0);
  });
});
