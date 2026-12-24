import { Observable } from "tswift/SwiftUI";
import type { Turn } from "@examples/chat/Model/Provider";

export interface TextFile {
  readonly name: string;
  readonly text: string;
}

export interface Message {
  readonly id: string;
  readonly role: Turn["role"];
  readonly text: string;
  readonly files?: readonly TextFile[];
  /** Which model answered. */
  readonly model?: string;
  /** Why the answer ends here, if it was not finished. */
  readonly problem?: string;
  readonly stopped?: boolean;
  /** How many of the oldest messages the model was not given. */
  readonly leftOut?: number;
}

/** A conversation as it is kept. */
export interface Saved {
  readonly id: string;
  readonly updated: number;
  readonly messages: readonly Message[];
}

export class Conversation extends Observable {
  readonly id: string;
  messages: readonly Message[];
  /** When something was last said, in milliseconds since 1970. */
  updated: number;
  /** The answer that is being written, all of it so far. */
  reply: string | null = null;
  /** Whether there is a `reply`, for those who do not want to hear of each of
   *  its pieces. */
  isAnswering = false;
  draft = "";
  files: readonly TextFile[] = [];
  /** What became of the last files that were dropped. */
  notice: string | null = null;

  constructor(
    { id, updated, messages }: Saved = {
      id: crypto.randomUUID(),
      updated: Date.now(),
      messages: [],
    },
  ) {
    super();
    this.id = id;
    this.updated = updated;
    this.messages = messages;
  }

  get title(): string {
    const [first] = this.messages;
    return shortened(
      first?.text
        .trim()
        .split("\n", 1)[0] ||
        first?.files?.[0]?.name ||
        "New Chat",
    );
  }

  /** Whether there is a question without an answer, or an answer to replace. */
  get canRetry(): boolean {
    return this.messages.length > 0 && !this.isAnswering;
  }

  get saved(): Saved {
    return { id: this.id, updated: this.updated, messages: this.messages };
  }
}

/** The toolbar gives a long title the room of its buttons. */
function shortened(title: string, most = 40): string {
  if (title.length <= most) return title;
  const space = title.lastIndexOf(" ", most);
  return `${title.slice(0, space > 0 ? space : most)}…`;
}

/** What a model is given of a message: the files, and then what was typed. */
export function turnOf({ role, text, files = [] }: Message): Turn {
  const parts = files.map((file) => {
    let fence = "```";
    while (file.text.includes(fence)) fence += "`";
    return `The file ${file.name}:\n\n${fence}\n${file.text}\n${fence}`;
  });
  return { role, text: [...parts, ...(text === "" ? [] : [text])].join("\n\n") };
}
