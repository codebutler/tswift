/**
 * Every kind of SwiftUI view, one at a time: pick one in the sidebar.
 *
 *   bun run examples/kitchen-sink/KitchenSinkApp.ts
 */
import {
  Font,
  ForEach,
  launchScenes,
  List,
  NavigationSplitView,
  Section,
  Text,
  View,
  VStack,
  WindowGroup,
} from "tswift/SwiftUI";
import { String } from "tswift/Swift";
import { catalog } from "@examples/kitchen-sink/entries";

/** One entry. Its id is its name, so each has state of its own. */
class Entry extends View {
  constructor(
    private readonly title: string,
    private readonly content: () => View,
  ) {
    super();
  }

  body() {
    return (
      VStack({ spacing: 24 }, () => [Text(this.title).font(Font.title2), this.content()])
        .padding(24)
        .navigationTitle(this.title)
    );
  }
}

export class KitchenSink extends View {
  private readonly selection = this.state<string | null>("Text", String);

  body() {
    const name = this.selection.value;
    const content = Object.values(catalog)
      .map((entries) => entries[name ?? ""])
      .find((made) => made !== undefined);
    return NavigationSplitView(
      {
        sidebar: () =>
          List({
            selection: this.selection,
            content: () =>
              ForEach(Object.keys(catalog), (category) =>
                Section(category, () =>
                  ForEach(Object.keys(catalog[category]!), (entry) => Text(entry)),
                ),
              ),
          }),
      },
      () => (content ? new Entry(name!, content).id(name!) : Text("Pick something")),
    );
  }
}

if (import.meta.main) {
  const app = launchScenes(() =>
    WindowGroup({ id: "main" }, () => new KitchenSink().frame({ minWidth: 700, minHeight: 480 })),
  );
  app.openWindow("main");
  await app.run();
}
