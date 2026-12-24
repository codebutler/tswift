import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Message, Saved, TextFile } from "@examples/chat/Model/Conversation";

type Fields = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;
const isMissingOr = (type: string, value: unknown): boolean =>
  value === undefined || typeof value === type;
const isFile = (value: unknown): value is TextFile =>
  isObject(value) && typeof value.name === "string" && typeof value.text === "string";
const isMessage = (value: unknown): value is Message =>
  isObject(value) &&
  typeof value.id === "string" &&
  typeof value.text === "string" &&
  (value.role === "user" || value.role === "assistant") &&
  (value.files === undefined || (Array.isArray(value.files) && value.files.every(isFile))) &&
  isMissingOr("string", value.model) &&
  isMissingOr("string", value.problem) &&
  isMissingOr("boolean", value.stopped) &&
  isMissingOr("number", value.leftOut);
const isSaved = (value: unknown): value is Saved =>
  isObject(value) &&
  typeof value.id === "string" &&
  typeof value.updated === "number" &&
  Array.isArray(value.messages) &&
  value.messages.every(isMessage);

/** Keeps conversations in a folder, a file for each. */
export class Store {
  private readonly conversations: string;
  private readonly settings: string;

  constructor(folder: string) {
    this.conversations = join(folder, "conversations");
    this.settings = join(folder, "settings.json");
    mkdirSync(this.conversations, { recursive: true });
  }

  /** All of them. A file that is not one is left as it is. */
  load(): Saved[] {
    return (
      readdirSync(this.conversations)
        .filter((name) => name.endsWith(".json"))
        .flatMap((name) => {
          const path = join(this.conversations, name);
          try {
            const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
            if (isSaved(saved)) return [saved];
            console.error(`${path} is not a conversation`);
          } catch (e) {
            console.error(`${path} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
          }
          return [];
        })
    );
  }

  save(conversation: Saved): void {
    this.write(join(this.conversations, `${conversation.id}.json`), conversation);
  }

  remove(id: string): void {
    rmSync(join(this.conversations, `${id}.json`), { force: true });
  }

  /** The model that was chosen last. */
  get model(): string | null {
    try {
      const settings: unknown = JSON.parse(readFileSync(this.settings, "utf8"));
      return isObject(settings) && typeof settings.model === "string" ? settings.model : null;
    } catch {
      return null;
    }
  }

  set model(model: string | null) {
    this.write(this.settings, { model });
  }

  /** In one step, so that a file is never half written. */
  private write(path: string, value: unknown): void {
    writeFileSync(`${path}.new`, JSON.stringify(value));
    renameSync(`${path}.new`, path);
  }
}
