import { AttributeContainer, AttributedString, AttributeScopes, URL } from "tswift/Foundation";
import {
  Alignment,
  Axis,
  Button,
  Color,
  Divider,
  Edge,
  Font,
  ForEach,
  Grid,
  GridRow,
  HorizontalAlignment,
  HStack,
  Image,
  PlainButtonStyle,
  RoundedRectangle,
  ScrollView,
  Spacer,
  Text,
  VerticalAlignment,
  View,
  VStack,
  when,
} from "tswift/SwiftUI";
import {
  type Alignment as Column,
  type Block,
  type Item,
  parse,
  type Run,
} from "@examples/chat/Model/Markdown";
import { copy } from "@examples/chat/Views/copy";

const COLUMNS = {
  left: HorizontalAlignment.leading,
  center: HorizontalAlignment.center,
  right: HorizontalAlignment.trailing,
} as const;
const HEADINGS = [Font.title2, Font.title3, Font.headline] as const;

/** An answer, block by block. While one is being written only its last block
 *  changes, and SwiftUI leaves the others as they are. */
export class MarkdownView extends View {
  constructor(private readonly text: string) {
    super();
  }

  body() {
    return blocks(parse(this.text), 12);
  }
}

const blocks = (all: readonly Block[], spacing: number): View =>
  VStack({ alignment: HorizontalAlignment.leading, spacing }, () =>
    ForEach(
      all.map((block, id) => ({ id, block })),
      ({ block }) => new BlockView(block),
    ),
  );

class BlockView extends View {
  constructor(private readonly block: Block) {
    super();
  }

  body(): View {
    const { block } = this;
    switch (block.k) {
      case "heading":
        return (
          styled(block.runs)
            .font(HEADINGS[Math.min(block.level, HEADINGS.length) - 1]!)
            .bold()
            .padding(Edge.Set.top, 4)
        );
      case "paragraph":
        return (
          styled(block.runs)
            .lineSpacing(3)
            .fixedSize({ horizontal: false, vertical: true })
        );
      case "code":
        return new CodeView(block.language, block.text);
      case "list":
        return VStack({ alignment: HorizontalAlignment.leading, spacing: 6 }, () =>
          ForEach(
            block.items.map((item, i) => ({
              id: i,
              item,
              mark: block.start === null ? "•" : `${block.start + i}.`,
            })),
            ({ item, mark }) => itemView(item, mark),
          ),
        );
      case "quote":
        return (
          blocks(block.blocks, 8)
            .foregroundStyle(Color.secondary)
            .padding(Edge.Set.leading, 14)
            .overlay({ alignment: Alignment.leading }, () =>
              RoundedRectangle({ cornerRadius: 1.5 })
                .fill(Color.secondary.opacity(0.4))
                .frame({ width: 3 }),
            )
        );
      case "table":
        return tableView(block.alignments, block.rows);
      case "rule":
        return Divider();
    }
  }
}

function itemView({ checked, blocks: inside }: Item, mark: string): View {
  return HStack({ alignment: VerticalAlignment.firstTextBaseline, spacing: 8 }, () => [
    checked === null
      ? Text({ verbatim: mark })
          .monospacedDigit()
          .foregroundStyle(Color.secondary)
      : Image({ systemName: checked ? "checkmark.square" : "square" }).foregroundStyle(
          Color.secondary,
        ),
    blocks(inside, 6),
  ]);
}

function tableView(
  alignments: readonly Column[],
  rows: readonly (readonly (readonly Run[])[])[],
): View {
  return (
    ScrollView(Axis.Set.horizontal, () =>
      Grid({ horizontalSpacing: 20, verticalSpacing: 7 }, () =>
        ForEach(
          rows.map((cells, id) => ({ id, cells })),
          ({ id, cells }) => [
            when(id === 1, () => Divider()),
            GridRow(() =>
              ForEach(
                cells.map((runs, column) => ({ id: column, runs })),
                (cell) =>
                  (id === 0 ? styled(cell.runs).bold() : styled(cell.runs)).gridColumnAlignment(
                    COLUMNS[alignments[cell.id] ?? "left"],
                  ),
              ),
            ),
          ],
        ),
      ).padding(12),
    )
      .fixedSize({ horizontal: false, vertical: true })
      .background(Color.primary.opacity(0.04), { in: RoundedRectangle({ cornerRadius: 10 }) })
  );
}

class CodeView extends View {
  private readonly copied = this.state(false);
  constructor(
    private readonly language: string | null,
    private readonly text: string,
  ) {
    super();
  }

  private async copy(): Promise<void> {
    copy(this.text);
    this.copied.value = true;
    await Bun.sleep(1500);
    this.copied.value = false;
  }

  body() {
    return VStack({ alignment: HorizontalAlignment.leading, spacing: 0 }, () => [
      HStack(() => [
        Text({ verbatim: this.language ?? "code" })
          .font(Font.caption)
          .foregroundStyle(Color.secondary),
        Spacer(),
        Button(
          {
            action: () => {
              void this.copy();
            },
          },
          () =>
            Image({ systemName: this.copied.value ? "checkmark" : "document.on.document" })
              .font(Font.caption)
              .foregroundStyle(Color.secondary),
        )
          .buttonStyle(PlainButtonStyle())
          .help("Copy the code"),
      ])
        .padding(Edge.Set.horizontal, 12)
        .padding(Edge.Set.top, 8),
      ScrollView(Axis.Set.horizontal, () =>
        Text({ verbatim: this.text })
          .font(Font.callout.monospaced())
          .lineSpacing(2)
          .padding(12),
      ),
    ]).background(Color.primary.opacity(0.05), { in: RoundedRectangle({ cornerRadius: 10 }) });
  }
}

const { LinkAttribute, InlinePresentationIntentAttribute } = AttributeScopes.FoundationAttributes;

/** `NSInlinePresentationIntent` (Foundation's NSAttributedString.h). */
const INTENT = {
  emphasized: 1n << 0n,
  stronglyEmphasized: 1n << 1n,
  code: 1n << 2n,
  strikethrough: 1n << 5n,
} as const;

/** Runs of text one after the other, as one `Text`. */
function styled(runs: readonly Run[]): Text {
  const all = AttributedString();
  for (const { text, bold, italic, code, struck, link } of runs) {
    const attributes = AttributeContainer();
    const rawValue =
      (italic ? INTENT.emphasized : 0n) |
      (bold ? INTENT.stronglyEmphasized : 0n) |
      (code ? INTENT.code : 0n) |
      (struck ? INTENT.strikethrough : 0n);
    if (rawValue !== 0n) attributes.setSubscript(InlinePresentationIntentAttribute, { rawValue });
    const address = link === undefined ? null : URL({ string: link });
    if (address) attributes.setSubscript(LinkAttribute, address);
    all.append(AttributedString(text, { attributes }));
  }
  return Text(all);
}
