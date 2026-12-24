/**
 * A call that has been made before asks Swift nothing about its types again.
 * That is counted, not timed: a busy machine changes one and not the other.
 */
import { expect, spyOn, test } from "bun:test";
import { asSwift } from "tswift";
import { Color, Text, VStack } from "tswift/SwiftUI";
import { swift } from "tswift/internal/swiftui/swift";

const { rt, types } = swift;
const QUESTIONS = [
  "swift_getGenericMetadata",
  "swift_getOpaqueTypeMetadata",
  "swift_conformsToProtocol",
  "swift_getTypeByMangledNameInContext",
] as const;

const calls: Readonly<Record<string, () => unknown>> = {
  "an initializer and modifiers": () =>
    Text("Hello")
      .bold()
      .padding(8),
  "a modifier whose overloads differ by protocol": () => Text("Hello").background(Color.red),
  "a string's method": () => asSwift("hello").uppercased(),
  "a builder": () => VStack(() => [Text("a"), Text("b")]),
};

for (const [name, call] of Object.entries(calls)) {
  test(name, () => {
    call();
    const spies = [
      spyOn(rt.dl, "resolve"),
      spyOn(types, "name"),
      ...QUESTIONS.map((q) => spyOn(rt.core, q)),
    ];
    try {
      call();
      expect(spies.map((s) => [s.getMockName(), s.mock.calls.length])).toEqual(
        spies.map((s) => [s.getMockName(), 0]),
      );
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
}
