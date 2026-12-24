import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { Observable } from "tswift/SwiftUI";
import {
  Conversation,
  type Message,
  type TextFile,
  turnOf,
} from "@examples/chat/Model/Conversation";
import { Problem, type Provider } from "@examples/chat/Model/Provider";
import type { Store } from "@examples/chat/Model/Store";

export interface ChatModel {
  readonly key: string;
  readonly name: string;
  readonly provider: Provider;
}

/** What the app knows: the conversations, the one that is shown, and who can
 *  answer. */
export class Chats extends Observable {
  /** Those with something in them, the one last written in first. */
  conversations: readonly Conversation[];
  current: Conversation;
  models: readonly ChatModel[] = [];
  /** Why a provider has no models. */
  problems: readonly { readonly provider: string; readonly text: string }[] = [];
  /** The key of the model that was chosen, also while it is not there. */
  private chosen: string | null;
  private readonly answering = new Map<string, AbortController>();

  constructor(
    private readonly store: Store,
    private readonly providers: readonly Provider[],
  ) {
    super();
    this.conversations = store
      .load()
      .map((saved) => new Conversation(saved))
      .sort((a, b) => b.updated - a.updated);
    this.current = this.conversations[0] ?? new Conversation();
    this.chosen = store.model;
  }

  /** Who answers next. */
  get model(): ChatModel | null {
    return this.models.find((m) => m.key === this.chosen) ?? this.models[0] ?? null;
  }

  get canSend(): boolean {
    const { isAnswering, draft, files } = this.current;
    return this.model !== null && !isAnswering && (draft.trim() !== "" || files.length > 0);
  }

  /** Ask the providers what they have. */
  async refresh(): Promise<void> {
    const found = await Promise.all(
      this.providers.map(async (provider) => ({ provider, ...(await provider.models()) })),
    );
    this.models = found.flatMap(({ provider, models }) =>
      models.map((name) => ({ key: `${provider.name}/${name}`, name, provider })),
    );
    this.problems = found.flatMap(({ provider, problem }) =>
      problem === null ? [] : [{ provider: provider.name, text: problem }],
    );
  }

  choose(key: string): void {
    this.chosen = key;
    this.store.model = key;
  }

  startNew(): void {
    if (this.current.messages.length > 0) this.current = new Conversation();
  }

  open(id: string): void {
    this.current = this.conversations.find((c) => c.id === id) ?? this.current;
  }

  remove(id: string): void {
    const at = this.conversations.findIndex((c) => c.id === id);
    if (at < 0) return;
    this.conversations = this.conversations.filter((c) => c.id !== id);
    this.answering
      .get(id)
      ?.abort();
    this.store.remove(id);
    if (this.current.id === id)
      this.current =
        this.conversations[Math.min(at, this.conversations.length - 1)] ?? new Conversation();
  }

  /** Have these files go with the next message. What is null is not one. */
  async attach(paths: readonly (string | null)[]): Promise<void> {
    const conversation = this.current;
    const read = await Promise.all(
      paths.map(async (path): Promise<TextFile | string> => {
        if (path === null) return "Only files on this Mac can be added.";
        const name = basename(path);
        try {
          return {
            name,
            text: new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)),
          };
        } catch (e) {
          return e instanceof TypeError ? `${name} is not a text file.` : `${name} cannot be read.`;
        }
      }),
    );
    conversation.files = [...conversation.files, ...read.filter((r) => typeof r !== "string")];
    const refused = read.filter((r) => typeof r === "string");
    conversation.notice = refused.length > 0 ? refused.join(" ") : null;
  }

  async send(): Promise<void> {
    if (!this.canSend) return;
    const { current } = this;
    const message: Message = {
      id: crypto.randomUUID(),
      role: "user",
      text: current.draft.trim(),
      ...(current.files.length > 0 ? { files: current.files } : {}),
    };
    current.messages = [...current.messages, message];
    [current.draft, current.files, current.notice] = ["", [], null];
    await this.answer(current);
  }

  /** Answer the last question, again if it has been. */
  async retry(): Promise<void> {
    const { current } = this;
    if (!current.canRetry || !this.model) return;
    if (current.messages.at(-1)?.role === "assistant")
      current.messages = current.messages.slice(0, -1);
    await this.answer(current);
  }

  stop(): void {
    this.answering
      .get(this.current.id)
      ?.abort();
  }

  /** The app is quitting: keep what there is of any answer. */
  close(): void {
    for (const id of this.answering.keys()) {
      const conversation = this.conversations.find((c) => c.id === id);
      if (!conversation?.reply) continue;
      const half: Message = {
        id: crypto.randomUUID(),
        role: "assistant",
        text: conversation.reply,
        stopped: true,
      };
      this.store.save({ ...conversation.saved, messages: [...conversation.messages, half] });
    }
  }

  private keep(conversation: Conversation): void {
    conversation.updated = Date.now();
    this.conversations = [conversation, ...this.conversations.filter((c) => c !== conversation)];
    this.store.save(conversation.saved);
  }

  private async answer(conversation: Conversation): Promise<void> {
    const model = this.model!;
    const stop = new AbortController();
    this.answering.set(conversation.id, stop);
    conversation.reply = "";
    conversation.isAnswering = true;
    this.keep(conversation);
    let [text, leftOut] = ["", 0];
    let problem: string | null = null;
    try {
      for await (const piece of model.provider.reply(
        model.name,
        conversation.messages.map(turnOf),
        stop.signal,
      )) {
        if (stop.signal.aborted) break;
        [text, leftOut] = [piece.text, piece.leftOut ?? 0];
        conversation.reply = text;
      }
      if (text.trim() === "" && !stop.signal.aborted) problem = `${model.name} said nothing.`;
    } catch (e) {
      if (!stop.signal.aborted)
        problem =
          e instanceof Problem
            ? e.message
            : `Something went wrong: ${e instanceof Error ? e.message : String(e)}`;
    }
    this.answering.delete(conversation.id);
    conversation.reply = null;
    conversation.isAnswering = false;
    // It may have been deleted meanwhile.
    if (!this.conversations.some((c) => c.id === conversation.id)) return;
    if (text !== "" || problem !== null) {
      conversation.messages = [
        ...conversation.messages,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text,
          model: model.name,
          ...(problem === null ? {} : { problem }),
          ...(stop.signal.aborted ? { stopped: true } : {}),
          ...(leftOut > 0 ? { leftOut } : {}),
        },
      ];
    }
    this.keep(conversation);
  }
}
