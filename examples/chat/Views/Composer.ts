import type { URL } from "tswift/Foundation";
import { caseOf } from "tswift";
import {
  Axis,
  bind,
  Button,
  Color,
  Edge,
  Font,
  ForEach,
  Glass,
  HierarchicalShapeStyle,
  HorizontalAlignment,
  HStack,
  Image,
  KeyEquivalent,
  PlainButtonStyle,
  PlainTextFieldStyle,
  RoundedRectangle,
  ScrollView,
  Text,
  TextField,
  TintShapeStyle,
  VerticalAlignment,
  View,
  VStack,
  when,
} from "tswift/SwiftUI";
import { UTType } from "tswift/UniformTypeIdentifiers";
import type * as Swift from "tswift/Swift";
import { Chats } from "@examples/chat/Model/Chats";
import { FileView } from "@examples/chat/Views/MessageView";

/** Where files that Swift gives are, and null for what is no file: the path of
 *  a link that was dropped could be that of a file here. */
export function pathsOf(urls: Swift.Array<URL>): (string | null)[] {
  const paths: (string | null)[] = [];
  urls.forEach((url) => {
    paths.push(url.isFileURL ? url.$path({ percentEncoded: false }) : null);
  });
  return paths;
}

/** Where a message is written, with its files, and sent. */
export class Composer extends View {
  private readonly isChoosing = this.state(false);

  body() {
    const chats = this.model(Chats);
    const conversation = chats.current;
    const { files, notice, isAnswering } = conversation;
    return (
      VStack({ alignment: HorizontalAlignment.leading, spacing: 8 }, () => [
        when(notice, (said) =>
          Text({ verbatim: said })
            .font(Font.callout)
            .foregroundStyle(Color.orange),
        ),
        when(files.length > 0, () =>
          ScrollView(Axis.Set.horizontal, () =>
            HStack(() =>
              ForEach(
                files.map((file, id) => ({ id, file })),
                ({ id, file }) =>
                  new FileView(file, () => {
                    conversation.files = files.filter((_, i) => i !== id);
                  }),
              ),
            ),
          ),
        ),
        HStack({ alignment: VerticalAlignment.lastTextBaseline, spacing: 10 }, () => [
          Button(
            {
              action: () => {
                this.isChoosing.value = true;
              },
            },
            () => Image({ systemName: "paperclip" }),
          )
            .buttonStyle(PlainButtonStyle())
            .foregroundStyle(HierarchicalShapeStyle.secondary)
            .help("Add text files")
            .accessibilityLabel("Add text files"),
          TextField("Message", { text: bind(conversation, "draft"), axis: Axis.vertical })
            .textFieldStyle(PlainTextFieldStyle())
            .lineLimit({ lowerBound: 1n, upperBound: 10n })
            .onSubmit(() => {
              void chats.send();
            }),
          when(
            isAnswering,
            () =>
              round("stop.circle.fill", "Stop", () => {
                chats.stop();
              }).keyboardShortcut(KeyEquivalent.escape, { modifiers: [] }),
            () =>
              round("arrow.up.circle.fill", "Send", () => {
                void chats.send();
              }).disabled(!chats.canSend),
          ),
        ]),
      ])
        .font(Font.body)
        .padding(Edge.Set.horizontal, 14)
        .padding(Edge.Set.vertical, 11)
        .glassEffect(Glass.regular, { in: RoundedRectangle({ cornerRadius: 22 }) })
        .fileImporter(
          {
            isPresented: this.isChoosing,
            allowedContentTypes: [UTType.text, UTType.data],
            allowsMultipleSelection: true,
          },
          (result) => {
            const its = caseOf(result);
            if (its.name === "success") void chats.attach(pathsOf(its.value));
          },
        )
    );
  }
}

const round = (symbol: string, title: string, run: () => void): View =>
  Button({ action: run }, () => Image({ systemName: symbol }).font(Font.title2))
    .buttonStyle(PlainButtonStyle())
    .foregroundStyle(TintShapeStyle())
    .help(title)
    .accessibilityLabel(title);
