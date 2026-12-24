import { URL } from "tswift/Foundation";
import {
  Button,
  Color,
  ContentUnavailableView,
  Edge,
  ForEach,
  Label,
  Link,
  ScrollAnchorRole,
  ScrollView,
  Text,
  TextSelectability,
  UnitPoint,
  VerticalEdge,
  View,
  VStack,
  when,
} from "tswift/SwiftUI";
import { Chats } from "@examples/chat/Model/Chats";
import type { Conversation } from "@examples/chat/Model/Conversation";
import { Composer, pathsOf } from "@examples/chat/Views/Composer";
import { MessageView, ReplyView } from "@examples/chat/Views/MessageView";

/** The conversation that is open, and where to go on with it. */
export class ConversationView extends View {
  private readonly isTarget = this.state(false);

  body() {
    const chats = this.model(Chats);
    return (
      VStack(() =>
        when(
          chats.current.messages.length > 0,
          () => new Messages(chats.current),
          () => new Welcome(),
        ),
      )
        .frame({ maxWidth: Infinity, maxHeight: Infinity })
        .safeAreaBar({ edge: VerticalEdge.bottom }, () =>
          new Composer()
            .frame({ maxWidth: 740 })
            .padding(Edge.Set.horizontal, 20)
            .padding(Edge.Set.bottom, 16),
        )
        .overlay(() =>
          when(this.isTarget.value, () =>
            Label("Add to the message", { systemImage: "text.badge.plus" })
              .frame({ maxWidth: Infinity, maxHeight: Infinity })
              .background(Color.accentColor.opacity(0.12)),
          ),
        )
        .dropDestination({
          for: URL,
          action: (urls) => {
            void chats.attach(pathsOf(urls));
            return true;
          },
          isTargeted: (value: boolean) => {
            this.isTarget.value = value;
          },
        })
    );
  }
}

/** What has been said, and what is being said. */
export class Messages extends View {
  constructor(private readonly conversation: Conversation) {
    super();
  }

  body() {
    const chats = this.model(Chats);
    const { conversation } = this;
    const { id, messages, isAnswering } = conversation;
    return (
      ScrollView(() =>
        VStack({ spacing: 24 }, () => [
          ForEach(messages, (message) => new MessageView(message, message === messages.at(-1))),
          when(isAnswering, () => new ReplyView(conversation)),
          // A question that was never answered.
          when(!isAnswering && messages.at(-1)?.role === "user", () =>
            Button("Answer", () => {
              void chats.retry();
            }).disabled(chats.model === null),
          ),
        ])
          .textSelection(TextSelectability.enabled)
          .frame({ maxWidth: 720 })
          .padding(Edge.Set.horizontal, 24)
          .padding(Edge.Set.vertical, 20)
          .frame({ maxWidth: Infinity }),
      )
        // It starts at its end and stays there while an answer grows. A short
        // one is at the top.
        .defaultScrollAnchor(UnitPoint.bottom, { for: ScrollAnchorRole.initialOffset })
        .defaultScrollAnchor(UnitPoint.bottom, { for: ScrollAnchorRole.sizeChanges })
        .id(id)
    );
  }
}

/** What is there before anything has been said. */
class Welcome extends View {
  body(): View {
    const { model, problems } = this.model(Chats);
    if (model) {
      return ContentUnavailableView({
        label: () =>
          Label("What’s on your mind?", { systemImage: "bubble.left.and.text.bubble.right" }),
        description: () =>
          Text(`${model.name} answers on this Mac. Drop text files here to ask about them.`),
      });
    }
    return ContentUnavailableView({
      label: () =>
        Label("No model to talk to", {
          systemImage: "bubble.left.and.exclamationmark.bubble.right",
        }),
      description: () =>
        VStack({ spacing: 6 }, () =>
          ForEach(
            problems.map((p) => ({ id: p.provider, ...p })),
            ({ text }) => Text({ verbatim: text }),
          ),
        ),
      actions: () =>
        Link("Get Ollama", { destination: URL({ string: "https://ollama.com/download" })! }),
    });
  }
}
