/** Apple's language model, which runs on the Mac. Only where it is turned on. */
import { expect, test } from "bun:test";
import { functionCatalog } from "tswift/_functions";
import { LanguageModelSession, SystemLanguageModel } from "tswift/FoundationModels";
import { caseOf, SwiftError } from "tswift";
import { compareVersions, macOSVersion } from "tswift/internal/runtime/os-version";
import { swift, typeObject } from "tswift/internal/swiftui/swift";

const isHere =
  swift.types.isAvailable("FoundationModels.SystemLanguageModel") &&
  SystemLanguageModel.default.isAvailable;

test.if(isHere)(
  "an answer comes in pieces, and the session remembers it",
  async () => {
    const session = LanguageModelSession({
      model: SystemLanguageModel.default,
      instructions: "Answer briefly.",
    });
    const pieces: string[] = [];
    const answer = session
      .streamResponse({ to: "Count from one to ten in words." })
      .makeAsyncIterator();
    for (let piece = await answer.next(); piece !== null; piece = await answer.next())
      pieces.push(String(piece.content));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.at(-1)!.length).toBeGreaterThan(pieces[0]!.length);
    // The instructions, the question and the answer.
    expect(session.transcript.count).toBe(3);
  },
  60_000,
);

test("an enum's case that is newer than the system says so", () => {
  const { caseVersions } = functionCatalog;
  expect(caseVersions["FoundationModels.Transcript.Entry"]!.data).toBe("27.2");
  const wrong = Object.entries(caseVersions)
    .filter(([type]) => swift.types.isAvailable(type))
    .flatMap(([type, cases]) =>
      Object.entries(cases)
        .filter(([, version]) => compareVersions(macOSVersion(), version) < 0)
        .filter(([name, version]) => {
          try {
            Reflect.get(typeObject<object>(type), name);
          } catch (e) {
            return !(e instanceof Error && e.message === `${type}.${name} needs macOS ${version}`);
          }
          return true;
        })
        .map(([name]) => `${type}.${name}`),
    );
  expect(wrong).toEqual([]);
});

test.if(swift.types.isAvailable("FoundationModels.SystemLanguageModel"))(
  "whether it can be used, and why not",
  () => {
    const model = SystemLanguageModel.default;
    const its = caseOf(model.availability);
    expect(its.name === "available").toBe(model.isAvailable);
    if (its.name === "unavailable")
      expect(caseOf(its.value).name).toBeOneOf([
        "deviceNotEligible",
        "appleIntelligenceNotEnabled",
        "modelNotReady",
      ]);
  },
);

test.if(isHere)(
  "a question that is too long says that it is",
  async () => {
    const session = LanguageModelSession({ model: SystemLanguageModel.default });
    const thrown: unknown = await session
      .respond({ to: "word ".repeat(9000) })
      .then(
        () => null,
        (e: unknown) => e,
      );
    const error = thrown instanceof SwiftError ? thrown.error : null;
    if (!(error instanceof LanguageModelSession.GenerationError))
      throw new Error(`not a GenerationError: ${String(thrown)}`);
    expect(caseOf(error).name).toBe("exceededContextWindowSize");
  },
  60_000,
);
