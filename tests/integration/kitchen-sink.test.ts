import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { catalog } from "@examples/kitchen-sink/entries";
import { KitchenSink } from "@examples/kitchen-sink/KitchenSinkApp";
import { Color } from "tswift/SwiftUI";
import { mounted } from "../helpers/mounted";

/** A body or closure that throws leaves a hole and says so on the console. */
describe("kitchen sink", () => {
  let errors: Mock<typeof console.error>;
  beforeEach(() => {
    errors = spyOn(console, "error");
  });
  afterEach(() => {
    errors.mockRestore();
  });

  const everything = Object.entries(catalog)
    .flatMap(([category, entries]) =>
      Object.entries(entries)
        .map(([name, view]) => [`${category}: ${name}`, view] as const),
    );

  test.each(everything)("%s draws something", (_, view) => {
    const shown = mounted(view());
    const pixels = shown.drawn();
    expect(errors.mock.calls).toEqual([]);
    expect(pixels.some((byte) => byte !== 0)).toBe(true);
    shown.close();
  });

  test("a view that draws nothing leaves every pixel clear", () => {
    const shown = mounted(Color.clear.frame({ width: 20, height: 20 }));
    expect(
      shown
        .drawn()
        .every((byte) => byte === 0),
    ).toBe(true);
    shown.close();
  });

  test("names are not used twice, since the sidebar selects by name", () => {
    const names = Object.values(catalog)
      .flatMap((entries) => Object.keys(entries));
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  test("the window has a sidebar and what is selected", () => {
    const shown = mounted(new KitchenSink(), { width: 900, height: 600 });
    const pixels = shown.drawn();
    expect(errors.mock.calls).toEqual([]);
    expect(pixels.some((byte) => byte !== 0)).toBe(true);
    shown.close();
  });
});
