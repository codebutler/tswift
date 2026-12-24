/** Who answers: Apple's model, or those in Ollama. */

export interface Turn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface Piece {
  /** All of the answer so far. */
  readonly text: string;
  /** How many of the oldest turns there was no room for. */
  readonly leftOut?: number;
}

export interface Provider {
  readonly name: string;
  /** What there is to choose from, or why there is nothing. */
  models(): Promise<{ readonly models: readonly string[]; readonly problem: string | null }>;
  /** The answer to the last turn, as it is written. It ends early once `signal`
   *  aborts, and throws a `Problem` if there is something to tell. */
  reply(model: string, turns: readonly Turn[], signal: AbortSignal): AsyncIterable<Piece>;
}

/** Something that went wrong, said so that whoever reads it can do something. */
export class Problem extends Error {
  override readonly name = "Problem";
}
