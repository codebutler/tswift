import { each } from "@examples/chat/Model/each";
import { Problem, type Piece, type Provider, type Turn } from "@examples/chat/Model/Provider";

/** One of `/api/tags`. What is said to a remote one leaves this Mac, so the
 *  chat has none of those (https://docs.ollama.com/api/tags). */
interface Listed {
  readonly name: string;
  readonly remote_model?: string;
  readonly remote_host?: string;
}

/** An answer to `/api/chat`, a line for each piece. */
interface Line {
  readonly message?: { readonly content: string };
  readonly done?: boolean;
  readonly error?: string;
}

/**
 * The models in Ollama, which has a server on this Mac while it runs
 * (https://github.com/ollama/ollama/blob/main/docs/api.md).
 */
export class Ollama implements Provider {
  readonly name = "Ollama";

  constructor(private readonly server = "http://127.0.0.1:11434") {}

  async models() {
    let answer: Response;
    try {
      answer = await fetch(`${this.server}/api/tags`);
    } catch {
      return { models: [], problem: "Ollama is not running." };
    }
    if (!answer.ok)
      return { models: [], problem: `Ollama does not list its models (${answer.status}).` };
    const { models } = (await answer.json()) as { models: readonly Listed[] };
    const here = models
      .filter((m) => !m.remote_host && !m.remote_model)
      .map((m) => m.name);
    return {
      models: here,
      problem:
        here.length > 0
          ? null
          : "Ollama has no models on this Mac yet. Get one with “ollama pull”.",
    };
  }

  async *reply(model: string, turns: readonly Turn[], signal: AbortSignal): AsyncGenerator<Piece> {
    try {
      yield* this.answer(model, turns, signal);
    } catch (e) {
      if (!signal.aborted) throw e;
    }
  }

  private async *answer(
    model: string,
    turns: readonly Turn[],
    signal: AbortSignal,
  ): AsyncGenerator<Piece> {
    let answer: Response;
    try {
      answer = await fetch(`${this.server}/api/chat`, {
        method: "POST",
        signal,
        body: JSON.stringify({
          model,
          stream: true,
          messages: turns.map(({ role, text }) => ({ role, content: text })),
        }),
      });
    } catch {
      throw new Problem("Ollama is not running.");
    }
    if (!answer.ok || !answer.body) {
      const { error } = (await answer
        .json()
        .catch(() => ({}))) as Line;
      throw new Problem(`Ollama: ${error ?? answer.statusText}`);
    }
    let text = "";
    let isDone = false;
    for await (const line of lines(answer.body)) {
      const { message, done, error } = JSON.parse(line) as Line;
      if (error !== undefined) throw new Problem(`Ollama: ${error}`);
      isDone ||= done === true;
      if (!message?.content) continue;
      text += message.content;
      yield { text };
    }
    if (!isDone) throw new Problem("Ollama stopped before the answer was finished.");
  }
}

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of each(body)) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop()!;
    yield* parts.filter((part) => part !== "");
  }
  if (rest !== "") yield rest;
}
