import {
  Button,
  ButtonRole,
  ForEach,
  InlinePickerStyle,
  Label,
  List,
  Menu,
  NavigationSplitView,
  Picker,
  type ScenePhase,
  Section,
  Text,
  TitleAndIconLabelStyle,
  ToolbarItem,
  ToolbarItemPlacement,
  View,
} from "tswift/SwiftUI";
import * as Swift from "tswift/Swift";
import { Chats } from "@examples/chat/Model/Chats";
import type { Conversation } from "@examples/chat/Model/Conversation";
import { ConversationView } from "@examples/chat/Views/ConversationView";

export class RootView extends View {
  private readonly scenePhase = this.environmentValue<ScenePhase>("scenePhase");

  body() {
    const chats = this.model(Chats);
    return (
      NavigationSplitView(
        { sidebar: () => new Sidebar().navigationSplitViewColumnWidth({ min: 230, ideal: 230 }) },
        () =>
          new ConversationView()
            .navigationTitle(chats.current.title)
            .toolbar(() =>
              ToolbarItem({ placement: ToolbarItemPlacement.primaryAction }, () => new ModelMenu()),
            ),
      )
        // Ollama may have been started, or been given a model, meanwhile.
        .onChange({ of: this.scenePhase.value }, () => {
          void chats.refresh();
        })
    );
  }
}

class Sidebar extends View {
  body() {
    const chats = this.model(Chats);
    const selection = {
      type: Swift.String,
      get value(): string | null {
        return chats.current.id;
      },
      set value(id) {
        if (id !== null) chats.open(id);
      },
    };
    return (
      List({ selection }, () =>
        ForEach(chats.conversations, (conversation) => new Row(conversation)),
      )
        .onDeleteCommand(() => {
          chats.remove(chats.current.id);
        })
        .toolbar(() =>
          ToolbarItem(() =>
            Button(
              {
                action: () => {
                  chats.startNew();
                },
              },
              () => Label("New Chat", { systemImage: "square.and.pencil" }),
            ).help("New Chat"),
          ),
        )
    );
  }
}

class Row extends View {
  constructor(private readonly conversation: Conversation) {
    super();
  }

  body() {
    const chats = this.model(Chats);
    const { conversation } = this;
    return (
      Text({ verbatim: conversation.title })
        .lineLimit(1n)
        .contextMenu(() =>
          Button("Delete", { role: ButtonRole.destructive }, () => {
            chats.remove(conversation.id);
          }),
        )
    );
  }
}

/** Who answers, and why somebody does not. */
class ModelMenu extends View {
  body() {
    const chats = this.model(Chats);
    const { models, problems } = chats;
    const name = chats.model?.name ?? "No model";
    const selection = {
      get value(): string {
        return chats.model?.key ?? "";
      },
      set value(key) {
        chats.choose(key);
      },
    };
    const providers = [...new Set(models.map((m) => m.provider.name))];
    return (
      Menu(
        {
          content: () => [
            Picker("Model", { selection }, () =>
              ForEach(
                providers.map((id) => ({ id })),
                ({ id }) =>
                  Section(id, () =>
                    ForEach(
                      models
                        .filter((m) => m.provider.name === id)
                        .map((m) => ({ id: m.key, name: m.name })),
                      ({ name }) => Text({ verbatim: name }),
                    ),
                  ),
              ),
            )
              .pickerStyle(InlinePickerStyle())
              .labelsHidden(),
            ForEach(
              problems.map((p) => ({ id: p.provider, ...p })),
              ({ id, text }) => Section(id, () => Text({ verbatim: text })),
            ),
          ],
        },
        () => Text({ verbatim: name }),
      )
        // A toolbar leaves the text out otherwise, and keeps the width of the first one.
        .labelStyle(TitleAndIconLabelStyle())
        .id(name)
        .help("Who answers")
    );
  }
}
