/** The chat example: what it does with what is typed, whoever answers. The
 *  views are drawn too, without a display. */
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chats } from "@examples/chat/Model/Chats";
import { each } from "@examples/chat/Model/each";
import { parse } from "@examples/chat/Model/Markdown";
import { Ollama } from "@examples/chat/Model/Ollama";
import { Problem, type Piece, type Provider, type Turn } from "@examples/chat/Model/Provider";
import { Store } from "@examples/chat/Model/Store";
import { Composer, pathsOf } from "@examples/chat/Views/Composer";
import { ConversationView, Messages } from "@examples/chat/Views/ConversationView";
import { MarkdownView } from "@examples/chat/Views/MarkdownView";
import { MessageView } from "@examples/chat/Views/MessageView";
import { RootView } from "@examples/chat/Views/RootView";
import { NSTableView } from "tswift/objc/AppKit/NSTableView";
import type { NSView } from "tswift/objc/AppKit/NSView";
import { objc } from "tswift/objc";
import { type View } from "tswift/SwiftUI";
import { swift } from "tswift/internal/swiftui/swift";
import { URL } from "tswift/Foundation";
import type * as Swift from "tswift/Swift";
import { mounted, type Mounted } from "../helpers/mounted";

/** Answers with what the test says, when it says so. */
class Scripted implements Provider {
  readonly name = "Scripted";
  asked: { model: string; turns: readonly Turn[] }[] = [];
  problem: string | null = null;
  private feed: ReadableStreamDefaultController<Piece> | null = null;

  async models() {
    return { models: this.problem === null ? ["one", "two"] : [], problem: this.problem };
  }

  async *reply(model: string, turns: readonly Turn[], signal: AbortSignal): AsyncGenerator<Piece> {
    this.asked.push({ model, turns });
    const stream = new ReadableStream<Piece>({
      start: (feed) => {
        this.feed = feed;
      },
    });
    signal.addEventListener("abort", () => {
      this.feed?.close();
    });
    yield* each(stream);
  }

  async say(...pieces: string[]) {
    for (const text of pieces) this.feed!.enqueue({ text });
    await Bun.sleep(1);
  }
  async end() {
    this.feed!.close();
    await Bun.sleep(1);
  }
  async fail(error: unknown) {
    this.feed!.error(error);
    await Bun.sleep(1);
  }
}

let folder: string;
let scripted: Scripted;
let chats: Chats;
const started = async (): Promise<Chats> => {
  const made = new Chats(new Store(folder), [scripted]);
  await made.refresh();
  return made;
};
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "chat-"));
  scripted = new Scripted();
  chats = await started();
});
afterEach(() => {
  rmSync(folder, { recursive: true });
});

async function ask(text: string): Promise<void> {
  chats.current.draft = text;
  void chats.send();
  await Bun.sleep(1);
}
const shown = (): string[] => chats.current.messages.map((m) => `${m.role}: ${m.text}`);

describe("a conversation", () => {
  test("is called after its first question, cut between words when that is long", async () => {
    await ask("Explain how a bicycle stays upright, in three short points.");
    expect(chats.current.title).toBe("Explain how a bicycle stays upright, in…");
    await scripted.end();
    chats.startNew();
    await ask("x".repeat(60));
    expect(chats.current.title).toBe(`${"x".repeat(40)}…`);
    await scripted.end();
  });

  test("shows an answer as it comes, and then keeps it", async () => {
    await ask("Hello\nthere");
    expect([chats.current.draft, chats.current.reply, chats.current.title]).toEqual([
      "",
      "",
      "Hello",
    ]);
    await scripted.say("Hi", "Hi you");
    expect(chats.current.reply).toBe("Hi you");
    expect(shown()).toEqual(["user: Hello\nthere"]);
    await scripted.end();
    expect(chats.current.reply).toBeNull();
    expect(shown()).toEqual(["user: Hello\nthere", "assistant: Hi you"]);
    await ask("More");
    expect(scripted.asked[1]).toEqual({
      model: "one",
      turns: [
        { role: "user", text: "Hello\nthere" },
        { role: "assistant", text: "Hi you" },
        { role: "user", text: "More" },
      ],
    });
  });

  test("nothing is sent for a blank draft, or during an answer", async () => {
    await ask("  \n");
    expect(scripted.asked).toEqual([]);
    await ask("One");
    await ask("Two");
    expect([scripted.asked.length, chats.current.draft]).toEqual([1, "Two"]);
  });

  test("stops, with what there is", async () => {
    await ask("Go");
    await scripted.say("Some");
    chats.stop();
    await Bun.sleep(1);
    expect(shown()).toEqual(["user: Go", "assistant: Some"]);
    expect(chats.current.messages[1]!.stopped).toBe(true);
    await ask("Again");
    chats.stop();
    await Bun.sleep(1);
    expect(shown().at(-1)).toBe("user: Again");
    expect(chats.current.canRetry).toBe(true);
  });

  test("tries again, in place of the last answer", async () => {
    await ask("Go");
    await scripted.say("Bad");
    await scripted.fail(new Problem("It broke."));
    expect(chats.current.messages[1]).toMatchObject({ text: "Bad", problem: "It broke." });
    chats.choose("Scripted/two");
    void chats.retry();
    await Bun.sleep(1);
    expect(shown()).toEqual(["user: Go"]);
    await scripted.say("Good");
    await scripted.end();
    expect(shown()).toEqual(["user: Go", "assistant: Good"]);
    expect(scripted.asked[1]).toEqual({ model: "two", turns: [{ role: "user", text: "Go" }] });
  });

  test("answers one while another is shown", async () => {
    await ask("First");
    const first = chats.current;
    chats.startNew();
    expect([
      chats.current.messages.length,
      chats.current.reply,
      chats.conversations.length,
    ]).toEqual([0, null, 1]);
    await scripted.say("Done");
    await scripted.end();
    expect(first.messages.length).toBe(2);
    expect(chats.current.messages).toEqual([]);
  });

  test("the one last written in comes first, and an empty one is not listed", async () => {
    for (const text of ["A", "B"]) {
      chats.startNew();
      await ask(text);
      await scripted.end();
    }
    chats.startNew();
    expect(chats.conversations.map((c) => c.title)).toEqual(["B", "A"]);
    chats.open(chats.conversations[1]!.id);
    await ask("A again");
    expect(chats.conversations.map((c) => c.title)).toEqual(["A", "B"]);
  });
});

describe("what is kept", () => {
  test("conversations and the model, for the next start", async () => {
    chats.choose("Scripted/two");
    await ask("Remember");
    await scripted.say("Yes");
    await scripted.end();
    const next = await started();
    expect(next.conversations.map((c) => [c.title, c.messages.length])).toEqual([["Remember", 2]]);
    expect(next.model?.key).toBe("Scripted/two");
    expect(next.current.messages.map((m) => m.text)).toEqual(["Remember", "Yes"]);
  });

  test("what had been said of an answer when the app quit", async () => {
    await ask("Go");
    await scripted.say("Half");
    chats.close();
    const [kept] = (await started()).conversations;
    expect(kept!.messages[1]).toMatchObject({ text: "Half", stopped: true });
  });

  test("a deleted one is gone, also if it was being answered", async () => {
    await ask("Go");
    await scripted.say("Half");
    chats.remove(chats.current.id);
    await Bun.sleep(1);
    expect([chats.conversations.length, chats.current.messages.length]).toEqual([0, 0]);
    expect((await started()).conversations).toEqual([]);
  });

  test("a file that is not a conversation is left alone", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    await ask("Fine");
    await scripted.end();
    writeFileSync(join(folder, "conversations", "broken.json"), "{");
    writeFileSync(join(folder, "conversations", "other.json"), '{"id":1}');
    expect((await started()).conversations.length).toBe(1);
    expect(errors).toHaveBeenCalledTimes(2);
    errors.mockRestore();
    expect(readFileSync(join(folder, "conversations", "broken.json"), "utf8")).toBe("{");
    expect(readdirSync(join(folder, "conversations")).length).toBe(3);
  });
});

describe("files", () => {
  test("go with the next message", async () => {
    writeFileSync(join(folder, "notes.txt"), "Buy milk");
    await chats.attach([join(folder, "notes.txt")]);
    expect(chats.current.files).toEqual([{ name: "notes.txt", text: "Buy milk" }]);
    await ask("What is there to do?");
    expect(chats.current.files).toEqual([]);
    expect(chats.current.messages[0]).toMatchObject({
      text: "What is there to do?",
      files: [{ name: "notes.txt" }],
    });
    expect(scripted.asked[0]!.turns[0]!.text).toBe(
      "The file notes.txt:\n\n```\nBuy milk\n```\n\nWhat is there to do?",
    );
  });

  test("one that is not text says so", async () => {
    writeFileSync(join(folder, "data.bin"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
    await chats.attach([join(folder, "data.bin"), join(folder, "nowhere.txt"), folder]);
    expect(chats.current.files).toEqual([]);
    expect(chats.current.notice).toContain("data.bin is not a text file");
    expect(chats.current.notice).toContain("nowhere.txt cannot be read");
  });

  test("one with a fence in it gets a longer fence", async () => {
    writeFileSync(join(folder, "a.md"), "```js\n1\n```");
    await chats.attach([join(folder, "a.md")]);
    await ask("");
    expect(scripted.asked[0]!.turns[0]!.text).toBe("The file a.md:\n\n````\n```js\n1\n```\n````");
    expect(chats.current.title).toBe("a.md");
  });
});

test("without a model it says why, and sends nothing", async () => {
  scripted.problem = "Turn it on.";
  chats = await started();
  expect([chats.model, chats.problems]).toEqual([
    null,
    [{ provider: "Scripted", text: "Turn it on." }],
  ]);
  await ask("Hello");
  expect([scripted.asked.length, chats.current.draft]).toEqual([0, "Hello"]);
  scripted.problem = null;
  await chats.refresh();
  expect(chats.model?.name).toBe("one");
});

describe("Markdown", () => {
  test("within a line", () => {
    expect(
      parse(
        "Some **bold *both*** `a < b` ~~no~~ &amp; <b>\nmore  \nnew [link](https://a.b/c) ![pic](file:///etc/passwd)",
      ),
    ).toEqual([
      {
        k: "paragraph",
        runs: [
          { text: "Some " },
          { text: "bold ", bold: true },
          { text: "both", bold: true, italic: true },
          { text: " " },
          { text: "a < b", code: true },
          { text: " " },
          { text: "no", struck: true },
          { text: " & <b> more\nnew " },
          { text: "link", link: "https://a.b/c" },
          { text: " pic" },
        ],
      },
    ]);
  });

  test("blocks, also inside of each other", () => {
    expect(parse("## Head\n\n3. a\n   - [x] b\n4. c\n\n> q\n\n---")).toEqual([
      { k: "heading", level: 2, runs: [{ text: "Head" }] },
      {
        k: "list",
        start: 3,
        items: [
          {
            checked: null,
            blocks: [
              { k: "paragraph", runs: [{ text: "a" }] },
              {
                k: "list",
                start: null,
                items: [{ checked: true, blocks: [{ k: "paragraph", runs: [{ text: "b" }] }] }],
              },
            ],
          },
          { checked: null, blocks: [{ k: "paragraph", runs: [{ text: "c" }] }] },
        ],
      },
      { k: "quote", blocks: [{ k: "paragraph", runs: [{ text: "q" }] }] },
      { k: "rule" },
    ]);
  });

  test("a table, and code that is still being written", () => {
    expect(parse("|a|b|\n|-|-:|\n|1|**2**|\n\n```ts\nconst a = 1;\n\n  b")).toEqual([
      {
        k: "table",
        alignments: ["left", "right"],
        rows: [
          [[{ text: "a" }], [{ text: "b" }]],
          [[{ text: "1" }], [{ text: "2", bold: true }]],
        ],
      },
      { k: "code", language: "ts", text: "const a = 1;\n\n  b" },
    ]);
  });
});

describe("Ollama", () => {
  let errors: Mock<typeof console.error>;
  beforeEach(() => {
    errors = spyOn(console, "error");
  });
  afterEach(() => {
    errors.mockRestore();
  });
  const all = async (pieces: AsyncIterable<Piece>): Promise<string[]> => {
    const out: string[] = [];
    for await (const { text } of pieces) out.push(text);
    return out;
  };
  const line = (content: string, done = false): string =>
    `${JSON.stringify({ message: { role: "assistant", content }, done })}\n`;
  const serving = (chat: (request: Request) => Response | Promise<Response>) =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      routes: {
        "/api/tags": Response.json({ models: [{ name: "llama3.2:latest" }, { name: "qwen3:8b" }] }),
        "/api/chat": { POST: chat },
      },
    });
  const chunked = (...chunks: string[]): Response =>
    new Response(
      new ReadableStream({
        async start(c) {
          for (const chunk of chunks) {
            c.enqueue(new TextEncoder().encode(chunk));
            await Bun.sleep(2);
          }
          c.close();
        },
      }),
    );

  test("lists its models, and puts a stream back together wherever it was cut", async () => {
    let body: unknown;
    const whole = line("Hé") + line("llo") + line("", true);
    await using server = serving(async (request) => {
      body = await request.json();
      const bytes = Buffer.from(whole);
      return new Response(
        new ReadableStream({
          async start(c) {
            // One byte at a time, so also in the middle of é.
            for (const byte of bytes) {
              c.enqueue(new Uint8Array([byte]));
              await Bun.sleep(0);
            }
            c.close();
          },
        }),
      );
    });
    const ollama = new Ollama(server.url.origin);
    expect(await ollama.models()).toEqual({
      models: ["llama3.2:latest", "qwen3:8b"],
      problem: null,
    });
    expect(
      (
        await all(
          ollama.reply("qwen3:8b", [{ role: "user", text: "Hi" }], new AbortController().signal),
        )
      ).at(-1),
    ).toBe("Héllo");
    expect(body).toMatchObject({
      model: "qwen3:8b",
      stream: true,
      messages: [{ role: "user", content: "Hi" }],
    });
  });

  test("says what went wrong, before an answer and in one", async () => {
    await using refusing = serving(() =>
      Response.json({ error: "model 'x' not found" }, { status: 404 }),
    );
    const signal = new AbortController().signal;
    await expect(all(new Ollama(refusing.url.origin).reply("x", [], signal))).rejects.toThrow(
      "model 'x' not found",
    );
    await using breaking = serving(() =>
      chunked(line("Some"), `${JSON.stringify({ error: "out of memory" })}\n`),
    );
    await expect(all(new Ollama(breaking.url.origin).reply("x", [], signal))).rejects.toThrow(
      "out of memory",
    );
    await using cut = serving(() => chunked(line("Some")));
    await expect(all(new Ollama(cut.url.origin).reply("x", [], signal))).rejects.toThrow(
      "stopped before",
    );
  });

  test("leaves out models that run on somebody else's computer", async () => {
    const remote = {
      name: "big:cloud",
      remote_model: "big",
      remote_host: "https://ollama.com:443",
    };
    let listed: object[] = [remote, { name: "llama3.2:latest" }];
    await using server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ models: listed }),
    });
    const ollama = new Ollama(server.url.origin);
    expect(await ollama.models()).toEqual({ models: ["llama3.2:latest"], problem: null });
    listed = [remote];
    expect(await ollama.models()).toMatchObject({
      models: [],
      problem: expect.stringContaining("on this Mac"),
    });
  });

  test("is not running, or has no models", async () => {
    const { problem, models } = await new Ollama("http://127.0.0.1:1").models();
    expect([models, problem]).toEqual([[], "Ollama is not running."]);
    await using empty = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ models: [] }),
    });
    expect((await new Ollama(empty.url.origin).models()).problem).toContain("has no models");
  });

  test("stops", async () => {
    let gone = false;
    await using server = serving((request) => {
      request.signal.addEventListener("abort", () => {
        gone = true;
      });
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(line("Some")));
          },
        }),
      );
    });
    const stop = new AbortController();
    const got: string[] = [];
    for await (const { text } of new Ollama(server.url.origin).reply("x", [], stop.signal)) {
      got.push(text);
      stop.abort();
    }
    await Bun.sleep(20);
    expect([got, gone]).toEqual([["Some"], true]);
  });
});

describe("its views", () => {
  let errors: Mock<typeof console.error>;
  let window: Mounted | null;
  beforeEach(() => {
    errors = spyOn(console, "error");
    window = null;
  });
  afterEach(() => {
    window?.close();
    expect(errors.mock.calls).toEqual([]);
    errors.mockRestore();
  });
  const size = { width: 600, height: 500 };
  const show = (view: View = new ConversationView()): Mounted =>
    (window = mounted(
      view
        .environment(chats)
        .frame(size),
      size,
    ));

  /** Do something, and expect it to be seen. */
  async function redraws(change: () => unknown): Promise<void> {
    const before = window!.drawn();
    await change();
    expect(
      Buffer.from(before)
        .equals(window!.drawn()),
    ).toBe(false);
  }

  test("show what is typed, that it is being answered, and an empty conversation", async () => {
    show();
    await redraws(() => {
      chats.current.draft = "Hello";
    });
    await redraws(() => {
      void chats.send();
    });
    await redraws(() => scripted.end());
    await redraws(() => {
      chats.startNew();
    });
  });

  // By themselves: a text field on glass, in Swift too, leaves what scrolls
  // behind it out of a picture that a view draws of itself.
  test("show an answer as it comes, how it ended, and the next question", async () => {
    await ask("Hello");
    show(new Messages(chats.current));
    await redraws(() => scripted.say("One"));
    await redraws(() => scripted.say("One, **two**"));
    await redraws(() => scripted.end());
    await redraws(() => ask("And then?"));
    await redraws(() => scripted.fail(new Problem("No more.")));
  });

  test("show a file, and what is not one", async () => {
    show();
    writeFileSync(join(folder, "a.txt"), "text");
    await redraws(() => chats.attach([join(folder, "a.txt")]));
    await redraws(() => chats.attach([folder]));
  });

  test("take files from a drop, and not the path of a link", async () => {
    writeFileSync(join(folder, "a b.txt"), "text");
    const drop = (...addresses: string[]) =>
      pathsOf(
        swift.take(
          swift.array(
            swift.types.nominal("Foundation.URL", []),
            addresses.map((a) => URL({ string: a })!),
          ),
        ) as Swift.Array<URL>,
      );
    expect(drop(`file://${folder}/a%20b.txt`, `https://example.com${folder}/a%20b.txt`)).toEqual([
      join(folder, "a b.txt"),
      null,
    ]);
    await chats.attach([null]);
    expect([chats.current.files, chats.current.notice]).toEqual([
      [],
      "Only files on this Mac can be added.",
    ]);
  });

  test("say so when nobody can answer, and go on when somebody can", async () => {
    scripted.problem = "Scripted is not running.";
    await chats.refresh();
    show();
    scripted.problem = null;
    await redraws(() => chats.refresh());
  });

  // A long conversation would be slow to follow otherwise.
  test("draw only the answer again for a piece of it", async () => {
    show();
    await ask("Hello");
    await scripted.say("First.\n\nSecond");
    window!.settle();
    const bodies = spyOn(MarkdownView.prototype, "body");
    const others = [ConversationView, Messages, Composer, MessageView].map((view) =>
      spyOn(view.prototype, "body"),
    );
    for (let i = 0; i < 5; i++) {
      await scripted.say(`First.\n\nSecond ${"and more ".repeat(i + 1)}`);
      window!.settle();
    }
    expect([bodies, ...others].map((of) => of.mock.calls.length)).toEqual([5, 0, 0, 0, 0]);
    bodies.mockRestore();
    for (const other of others) other.mockRestore();
    await scripted.end();
  });

  test("draw every kind of Markdown", () => {
    const text = [
      "# One",
      "*a* **b** `c` ~~d~~ [e](https://example.com)",
      "- one\n  1. two\n- [x] three",
      "> said",
      "| a | b |\n|:-:|--:|\n| 1 | 2 |",
      "```ts\nlet a = 1;\n```",
      "---",
    ];
    for (const part of text) {
      const drawn = mounted(new MarkdownView(part).frame({ width: 300, height: 120 }), {
        width: 300,
        height: 120,
      });
      expect(
        drawn
          .drawn()
          .some((byte) => byte !== 0),
        part,
      ).toBe(true);
      drawn.close();
    }
  });

  test("have a list with every conversation, and the open one selected", async () => {
    await ask("A");
    await scripted.end();
    chats.startNew();
    await ask("B");
    await scripted.end();
    window = mounted(
      new RootView()
        .environment(chats)
        .frame({ width: 800, height: 500 }),
      { width: 800, height: 500 },
    );
    const lists: NSTableView[] = [];
    const look = (view: NSView): void => {
      if (view.isKindOfClass(objc.NSTableView)) lists.push(NSTableView.wrap(view));
      for (let i = 0n; i < view.subviews.count; i++) look(view.subviews.objectAtIndex(i));
    };
    look(window.view);
    expect(lists.map((list) => [Number(list.numberOfRows), Number(list.selectedRow)])).toEqual([
      [2, 0],
    ]);
    chats.open(chats.conversations[1]!.id);
    window.settle();
    expect(Number(lists[0]!.selectedRow)).toBe(1);
  });
});
