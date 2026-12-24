import {
  Alignment,
  Button,
  Color,
  ControlSize,
  Edge,
  Font,
  ForEach,
  HierarchicalShapeStyle,
  HorizontalAlignment,
  HStack,
  Image,
  Label,
  PlainButtonStyle,
  ProgressView,
  RoundedRectangle,
  Spacer,
  Text,
  TintShapeStyle,
  View,
  VStack,
  when,
} from "tswift/SwiftUI";
import { Chats } from "@examples/chat/Model/Chats";
import type { Conversation, Message, TextFile } from "@examples/chat/Model/Conversation";
import { copy } from "@examples/chat/Views/copy";
import { MarkdownView } from "@examples/chat/Views/MarkdownView";

/** What was asked, or what was answered. */
export class MessageView extends View {
  constructor(
    private readonly message: Message,
    private readonly isLast: boolean,
  ) {
    super();
  }

  body() {
    const { text, role, files = [] } = this.message;
    if (role === "assistant") return new AnswerView(this.message, this.isLast);
    return HStack({ spacing: 0 }, () => [
      Spacer({ minLength: 80 }),
      VStack({ alignment: HorizontalAlignment.trailing, spacing: 6 }, () => [
        ForEach(
          files.map((file, id) => ({ id, file })),
          ({ file }) => new FileView(file),
        ),
        when(text !== "", () =>
          Text({ verbatim: text })
            .lineSpacing(3)
            .padding(Edge.Set.horizontal, 14)
            .padding(Edge.Set.vertical, 9)
            .background(TintShapeStyle().opacity(0.16), {
              in: RoundedRectangle({ cornerRadius: 18 }),
            }),
        ),
      ]),
    ]);
  }
}

class AnswerView extends View {
  constructor(
    private readonly message: Message,
    private readonly isLast: boolean,
  ) {
    super();
  }

  body() {
    const chats = this.model(Chats);
    const { text, problem, stopped, leftOut, model } = this.message;
    const remarks = [
      ...(stopped ? ["Stopped"] : []),
      ...(leftOut
        ? [`${leftOut} older ${leftOut === 1 ? "message" : "messages"} left out, for lack of room`]
        : []),
    ];
    return VStack({ alignment: HorizontalAlignment.leading, spacing: 10 }, () => [
      when(text !== "", () => new MarkdownView(text)),
      when(problem, (said) =>
        Label(said, { systemImage: "exclamationmark.triangle" }).foregroundStyle(Color.orange),
      ),
      HStack({ spacing: 14 }, () => [
        when(text !== "", () =>
          action("document.on.document", "Copy", () => {
            copy(text);
          }),
        ),
        when(this.isLast, () =>
          action("arrow.clockwise", "Try again", () => {
            void chats.retry();
          }).disabled(chats.model === null),
        ),
        Text({
          verbatim: [model, ...remarks]
            .filter(Boolean)
            .join(" · "),
        })
          .font(Font.caption)
          .foregroundStyle(HierarchicalShapeStyle.secondary),
      ]),
    ]).frame({ maxWidth: Infinity, alignment: Alignment.leading });
  }
}

const action = (symbol: string, title: string, run: () => void) =>
  Button({ action: run }, () => Image({ systemName: symbol }))
    .buttonStyle(PlainButtonStyle())
    .foregroundStyle(HierarchicalShapeStyle.secondary)
    .help(title)
    .accessibilityLabel(title);

/** The answer that is being written. Only this reads it, so nothing else is
 *  drawn again for each piece. */
export class ReplyView extends View {
  constructor(private readonly conversation: Conversation) {
    super();
  }

  body() {
    const { reply } = this.conversation;
    return VStack({ alignment: HorizontalAlignment.leading }, () =>
      when(
        reply !== null && reply !== "",
        () => new MarkdownView(reply ?? ""),
        () => ProgressView().controlSize(ControlSize.small),
      ),
    ).frame({ maxWidth: Infinity, alignment: Alignment.leading });
  }
}

/** A file that goes with a message. */
export class FileView extends View {
  constructor(
    private readonly file: TextFile,
    private readonly remove: (() => void) | null = null,
  ) {
    super();
  }

  body() {
    return (
      HStack({ spacing: 6 }, () => [
        Image({ systemName: "text.document" }).foregroundStyle(Color.secondary),
        Text({ verbatim: this.file.name }).lineLimit(1n),
        when(this.remove, (remove) =>
          Button({ action: remove }, () => Image({ systemName: "xmark.circle.fill" }))
            .buttonStyle(PlainButtonStyle())
            .foregroundStyle(HierarchicalShapeStyle.secondary)
            .help("Remove")
            .accessibilityLabel(`Remove ${this.file.name}`),
        ),
      ])
        .font(Font.callout)
        .padding(Edge.Set.horizontal, 10)
        .padding(Edge.Set.vertical, 6)
        .background(Color.primary.opacity(0.06), { in: RoundedRectangle({ cornerRadius: 8 }) })
    );
  }
}
