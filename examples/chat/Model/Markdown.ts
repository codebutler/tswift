/**
 * Markdown as the views draw it. Bun has the parser, which gives a tree of
 * HTML's elements; SwiftUI's own `Text` knows only what is within a line.
 */

/** Some text that looks the same all through. */
export interface Run {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly code?: true;
  readonly struck?: true;
  readonly link?: string;
}
export interface Item {
  readonly checked: boolean | null;
  readonly blocks: readonly Block[];
}
export type Alignment = "left" | "center" | "right";
export type Block =
  | { readonly k: "heading"; readonly level: number; readonly runs: readonly Run[] }
  | { readonly k: "paragraph"; readonly runs: readonly Run[] }
  | { readonly k: "code"; readonly language: string | null; readonly text: string }
  | { readonly k: "list"; readonly start: number | null; readonly items: readonly Item[] }
  | { readonly k: "quote"; readonly blocks: readonly Block[] }
  | {
      readonly k: "table";
      readonly alignments: readonly Alignment[];
      readonly rows: readonly (readonly (readonly Run[])[])[];
    }
  | { readonly k: "rule" };

interface Element {
  readonly type?: unknown;
  readonly props: {
    readonly children?: readonly Node[];
    readonly href?: string;
    readonly src?: string;
    readonly alt?: string;
    readonly language?: string;
    readonly start?: number;
    readonly checked?: boolean;
    readonly align?: Alignment;
  };
}
type Node = string | Element;
type Style = Omit<Run, "text">;

const BLOCKS: ReadonlySet<unknown> = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "pre",
  "ul",
  "ol",
  "blockquote",
  "table",
  "hr",
]);
const STYLES: Readonly<Record<string, Style>> = {
  strong: { bold: true },
  em: { italic: true },
  code: { code: true },
  del: { struck: true },
};

export function parse(markdown: string): Block[] {
  // HTML is shown as it was written.
  const root = Bun.markdown.react(markdown, undefined, {
    autolinks: true,
    noHtmlBlocks: true,
    noHtmlSpans: true,
  }) as Element;
  return blocksOf(root.props.children ?? []);
}

/** The blocks among these, and what is between them as paragraphs, which is how
 *  the items of a list without blank lines are written. */
function blocksOf(nodes: readonly Node[]): Block[] {
  const out: Block[] = [];
  let loose: Node[] = [];
  const paragraph = (): void => {
    const runs = runsOf(loose);
    if (runs.some((r) => r.text.trim() !== "")) out.push({ k: "paragraph", runs });
    loose = [];
  };
  for (const node of nodes) {
    if (typeof node === "string" || !BLOCKS.has(node.type)) {
      loose.push(node);
      continue;
    }
    paragraph();
    out.push(blockOf(node));
  }
  paragraph();
  return out;
}

const children = (element: Element, type?: string): Element[] =>
  (element.props.children ?? []).filter(
    (c): c is Element => typeof c !== "string" && (type === undefined || c.type === type),
  );

function blockOf(element: Element): Block {
  const { type, props } = element;
  const inside = props.children ?? [];
  switch (type) {
    case "p":
      return { k: "paragraph", runs: runsOf(inside) };
    case "pre":
      return {
        k: "code",
        language: props.language ?? null,
        text: runsOf(inside, { code: true })
          .map((run) => run.text)
          .join("")
          .replace(/\n$/, ""),
      };
    case "ul":
    case "ol":
      return {
        k: "list",
        start: type === "ol" ? (props.start ?? 1) : null,
        items: children(element, "li").map((li) => ({
          checked: li.props.checked ?? null,
          blocks: blocksOf(li.props.children ?? []),
        })),
      };
    case "blockquote":
      return { k: "quote", blocks: blocksOf(inside) };
    case "table": {
      const rows = children(element)
        .flatMap((part) => children(part, "tr"))
        .map((row) => children(row));
      return {
        k: "table",
        alignments: (rows[0] ?? []).map((c) => c.props.align ?? "left"),
        rows: rows.map((row) => row.map((c) => runsOf(c.props.children ?? []))),
      };
    }
    case "hr":
      return { k: "rule" };
    default:
      return { k: "heading", level: Number(String(type).slice(1)), runs: runsOf(inside) };
  }
}

function runsOf(nodes: readonly Node[], style: Style = {}): Run[] {
  const runs = nodes.flatMap((node): Run[] => {
    // A line that only ends in the source goes on here.
    if (typeof node === "string")
      return [{ text: node === "\n" && !style.code ? " " : node, ...style }];
    const { type, props } = node;
    if (type === "br") return [{ text: "\n", ...style }];
    // A picture is not loaded, as a model could name any address.
    if (type === "img")
      return [{ text: props.alt || props.src || "", ...linked(style, props.src) }];
    if (type === "a") return runsOf(props.children ?? [], linked(style, props.href));
    return runsOf(props.children ?? [], { ...style, ...STYLES[String(type)] });
  });
  // The parser cuts text at each `&` and the like.
  return runs.reduce<Run[]>((out, run) => {
    const { text, ...its } = run;
    const { text: before, ...last } = out.at(-1) ?? { text: "" };
    if (out.length > 0 && Bun.deepEquals(its, last))
      out[out.length - 1] = { ...its, text: before + text };
    else out.push(run);
    return out;
  }, []);
}

/** Only the kinds of link that open in a browser or in Mail. */
function linked(style: Style, address: string | undefined): Style {
  const url = address === undefined ? null : URL.parse(address);
  return url && ["https:", "http:", "mailto:"].includes(url.protocol)
    ? { ...style, link: url.href }
    : style;
}
