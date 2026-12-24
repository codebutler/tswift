import {
  LanguageModelSession,
  SystemLanguageModel,
  Transcript,
  type Transcript$Entry,
} from "tswift/FoundationModels";
import * as Swift from "tswift/Swift";
import { caseOf, specialized, SwiftError } from "tswift";
import { each } from "@examples/chat/Model/each";
import { Problem, type Piece, type Provider, type Turn } from "@examples/chat/Model/Provider";

const INSTRUCTIONS =
  "You are a helpful assistant in a chat. Answer in the language of the question. Use Markdown where it helps, with the language after the fence of a code block.";
/** Tokens to leave for the answer: its context is for both. */
const FOR_THE_ANSWER = 1000;

const WHY_NOT = {
  deviceNotEligible: "This Mac cannot run Apple Intelligence.",
  appleIntelligenceNotEnabled: "Apple Intelligence is off. Turn it on in System Settings.",
  modelNotReady: "Apple’s model is still being downloaded.",
} as const;

/** What went wrong, by the case of the error. */
const SAID: Readonly<Record<string, string>> = {
  exceededContextWindowSize:
    "This is more than Apple’s model can hold. Start a new chat, or ask about less.",
  assetsUnavailable: "Apple’s model is not ready. Try again in a while.",
  guardrailViolation: "Apple’s model does not answer this: its safety check stopped it.",
  refusal: "Apple’s model declined to answer.",
  unsupportedLanguageOrLocale: "Apple’s model does not know this language.",
  rateLimited: "Apple’s model has had too many questions. Try again in a while.",
};

const textOf = (text: string) => [
  Transcript.Segment.text(Transcript.TextSegment({ content: text })),
];
const entryOf = ({ role, text }: Turn): Transcript$Entry =>
  role === "user"
    ? Transcript.Entry.prompt(Transcript.Prompt({ segments: textOf(text) }))
    : Transcript.Entry.response(Transcript.Response({ assetIDs: [], segments: textOf(text) }));

/** Apple's language model, which runs on this Mac and is part of macOS. */
export class AppleModel implements Provider {
  readonly name = "Apple";
  private readonly model = SystemLanguageModel.default;

  async models() {
    const its = caseOf(this.model.availability);
    return its.name === "available"
      ? { models: ["Apple Intelligence"], problem: null }
      : { models: [], problem: WHY_NOT[caseOf(its.value).name] };
  }

  async *reply(_model: string, turns: readonly Turn[], signal: AbortSignal): AsyncGenerator<Piece> {
    const question = turns.at(-1)!.text;
    try {
      const { entries, leftOut } = await this.fitting(turns);
      if (signal.aborted) return;
      const session = LanguageModelSession({
        model: this.model,
        tools: [],
        transcript: Transcript({ entries }),
      });
      const answer = session
        .streamResponse({ to: question })
        .makeAsyncIterator();
      // A task of Swift's, as only that can be cancelled while it waits.
      let task: Swift.Task | undefined;
      const cancel = (): void => {
        task?.cancel();
      };
      const pieces = new ReadableStream<Piece>({
        start(to) {
          task = specialized(
            Swift.Task,
            Swift.Bool,
            Swift.Never,
          )({
            operation: async () => {
              try {
                for (let piece = await answer.next(); piece !== null; piece = await answer.next())
                  to.enqueue({ text: String(piece.content), leftOut });
                to.close();
              } catch (e) {
                to.error(e);
              }
              return true;
            },
          });
        },
        cancel,
      });
      signal.addEventListener("abort", cancel, { once: true });
      yield* each(pieces);
    } catch (e) {
      if (!signal.aborted) throw problemOf(e);
    }
  }

  /** The instructions and as many of the turns before the last as there is
   *  room for, whole questions with their answers. */
  private async fitting(
    turns: readonly Turn[],
  ): Promise<{ readonly entries: readonly Transcript$Entry[]; readonly leftOut: number }> {
    const instructions = Transcript.Entry.instructions(
      Transcript.Instructions({ segments: textOf(INSTRUCTIONS), toolDefinitions: [] }),
    );
    const entries = turns.map(entryOf);
    const room = Number(this.model.contextSize) - FOR_THE_ANSWER;
    const tokens = async (from: number): Promise<number> =>
      Number(await this.model.tokenCount({ for: [instructions, ...entries.slice(from)] }));
    let from = 0;
    while ((await tokens(from)) > room) {
      if (from === turns.length - 1) throw new Problem(SAID.exceededContextWindowSize!);
      const next = turns.findIndex((turn, i) => i > from && turn.role === "user");
      from = next < 0 ? turns.length - 1 : next;
    }
    return { entries: [instructions, ...entries.slice(from, -1)], leftOut: from };
  }
}

function problemOf(thrown: unknown): unknown {
  const error = thrown instanceof SwiftError ? thrown.error : null;
  const said =
    error instanceof LanguageModelSession.GenerationError ? SAID[caseOf(error).name] : undefined;
  return said === undefined ? thrown : new Problem(said);
}
