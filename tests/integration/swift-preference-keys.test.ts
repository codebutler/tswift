/** Preferences written in TypeScript: what views tell the ones around them. */
import { describe, expect, test } from "bun:test";
import { Color, HStack, Text, type View, VStack } from "tswift/SwiftUI";
import { String } from "tswift/Swift";
import { preferenceKey } from "tswift/internal/swiftui/preference-key";
import { equal } from "tswift/internal/swiftui/swift";
import { View as Written } from "tswift/internal/swiftui/view";
import { mounted } from "../helpers/mounted";

/** What a parent is told about `content`. */
function told(key: ReturnType<typeof preferenceKey>, content: () => View[]): unknown[] {
  const seen: unknown[] = [];
  mounted(
    HStack(content).onPreferenceChange(key, (value) => {
      seen.push(value);
    }),
  ).close();
  return seen;
}
const saying = (key: ReturnType<typeof preferenceKey>, value: unknown): View =>
  Text("a").preference({ key, value }) as View;

describe("a preference key", () => {
  test("puts together what several views say, in their order", () => {
    const Names = preferenceKey("", (value, next) => value + next);
    expect(
      told(Names, () => [
        saying(Names, "a long enough name, "),
        saying(Names, "b"),
        saying(Names, "c"),
      ]).at(-1),
    ).toBe("a long enough name, bc");
  });

  test("each is its own, whatever it holds", () => {
    const Widest = preferenceKey(0, Math.max);
    const Narrowest = preferenceKey(1000, Math.min);
    const both = (key: typeof Widest): unknown =>
      told(key, () => [3, 7, 5].flatMap((n) => [saying(Widest, n), saying(Narrowest, n)])).at(-1);
    expect([both(Widest), both(Narrowest)]).toEqual([7, 3]);
  });

  test("is its default where nobody says anything", () => {
    const seen: unknown[] = [];
    const Tint = preferenceKey(Color.red, (_, next) => next);
    mounted(
      Text("a").overlayPreferenceValue(Tint, (value) => {
        seen.push(value);
        return Text("b");
      }),
    ).close();
    expect(equal(seen[0] as Color, Color.red)).toBe(true);
  });

  test("may hold nothing at first, if it says what it can", () => {
    const Title = preferenceKey<string | null>(null, (value, next) => next ?? value, String);
    expect(told(Title, () => [saying(Title, "first"), saying(Title, null)]).at(-1)).toBe("first");
    expect(() => saying(preferenceKey(0, Math.max), null)).toThrow(TypeError);
  });

  test("a view changes by what its content says", () => {
    const Count = preferenceKey(0, (value, next) => value + next);
    const drawn: number[] = [];
    class Counted extends Written {
      total = this.state(0);
      body(): View {
        drawn.push(this.total.value);
        return VStack(() => [
          Text(`${this.total.value}`),
          saying(Count, 2),
          saying(Count, 3),
        ]).onPreferenceChange(Count, (n) => {
          this.total.value = Number(n);
        });
      }
    }
    mounted(new Counted()).close();
    expect(drawn).toEqual([0, 5]);
  });
});
