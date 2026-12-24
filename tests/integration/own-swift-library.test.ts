/** A Swift library that is not Apple's, called as Apple's are. Its bindings are
 *  made from its interface by `tswift` (see tests/fixtures/Makefile). */
import { describe, expect, test } from "bun:test";
import { asSwift, equal, keyPath, SwiftError } from "tswift";
import { Color, Text, VStack } from "tswift/SwiftUI";
import {
  anyTool,
  both,
  Box,
  combine,
  handing,
  Cookbook,
  Course,
  halves,
  Knife,
  Ledger,
  PrettyEncoder,
  Recipe,
  RecipeRow,
  Shelf,
  titles,
  Tool,
} from "../fixtures/generated/testownlibrary";
import { skippedFunctions } from "../fixtures/generated/testownlibrary.library";
import { Menu } from "../fixtures/generated/testownlibraryuser";
import { measureView } from "../helpers/measure-view";

describe("a Swift library that is not Apple's", () => {
  test("types, methods and a default argument the compiler has to make", () => {
    const soup = Recipe({ id: 1, title: "Soup" });
    expect([soup.title, soup.servings]).toEqual(["Soup", 4]);
    expect(soup.scaled({ by: 2.5 }).servings).toBe(10);
    expect(Recipe.usualServings()).toBe(4);
  });

  test("a function there is only source of", () => {
    expect(Recipe({ id: 1, title: "Soup" }).isForMany).toBe(false);
    expect(Recipe({ id: 1, title: "Soup", servings: 6n }).isForMany).toBe(true);
  });

  test("a class, errors and async functions", async () => {
    const book = Cookbook();
    expect(() => book.first()).toThrow("KitchenError");
    book.add(Recipe({ id: 1, title: "Soup" }));
    expect(book.first().title).toBe("Soup");
    expect(book.recipes.count).toBe(1);
    expect((await book.load("Pie")).title).toBe("Pie");
  });

  test("a method of a class is that of what the object is", async () => {
    const tool = Tool();
    expect([tool.name(), tool.uses, tool.isUsed()]).toEqual(["tool", 0, false]);
    tool.uses = 3;
    expect([tool.uses, tool.isUsed()]).toEqual([3, true]);
    const knife = anyTool();
    expect(knife.name()).toBe("knife");
    expect(knife.use({ on: "bread", times: 2n })).toBe("knife on bread");
    expect(knife.uses).toBe(2);
    expect(Knife().name()).toBe("knife");
    expect([Tool.kind(), Knife.kind()]).toEqual(["any", "sharp"]);
    expect(await knife.sharpen()).toBe("sharp");
    await expect(tool.sharpen()).rejects.toThrow("KitchenError");
  });

  test("a subclass can add a setter, and inherit from one of Apple's", () => {
    const knife = Knife();
    knife.weight = 120;
    expect([knife.weight, knife.grams, Tool().weight]).toEqual([120, 120, 1]);
    const data = PrettyEncoder().encode([1n]);
    expect(
      Buffer.from(data.base64EncodedString(), "base64")
        .toString(),
    ).toBe("[\n  1\n]");
  });

  test("a closure gives several values of types that only its caller knows", () => {
    expect(both((n: string, x: number) => [`${n}!`, x * 2] as const, "a", 1.25)).toBe(
      '("a!", 2.5)',
    );
  });

  test("a closure is given closures of Swift's, for as long as they are there", async () => {
    let kept!: (n: bigint) => string;
    let later!: (n: bigint) => Promise<number | bigint>;
    expect(
      handing((now, slowly) => {
        kept = now;
        later = slowly;
        expect(() => now(-1n)).toThrow(SwiftError);
        return now(5n);
      }),
    ).toBe("5!");
    expect(() => kept(1n)).toThrow("only while the function runs that it was given to");
    expect(await later(21n)).toBe(42);
  });

  test("a property that is only lent can be read", () => {
    const ledger = Ledger({ unit: "kg" });
    expect([ledger.note, ledger.wide]).toEqual(["swift", [1, 2, 3, 4]]);
  });

  test("an override is left out only where what it overrides can be called", () => {
    expect(skippedFunctions.filter((s) => /Tool|Knife|PrettyEncoder/.test(s))).toEqual([
      "testownlibrary.Knife.join(part:part:): it overrides what cannot be called",
      "testownlibrary.Tool.join(part:part:): two arguments labelled part, which an object cannot hold",
    ]);
  });

  test("a generic class's too", () => {
    const box = Box("egg");
    box.item = "nut";
    expect(box.item).toBe("nut");
    expect(box.pair({ with: 2n })).toEqual(["nut", 2]);
  });

  test("enum cases", () => {
    expect(equal(Course.dessert({ sweetness: 3n }), Course.dessert({ sweetness: 3n }))).toBe(true);
    expect(equal(Course.main(Recipe({ id: 1, title: "Soup" })), Course.starter)).toBe(false);
  });

  test("a generic function with a closure", () => {
    const all = [1n, 2n, 3n].map((id) => Recipe({ id, title: `r${id}`, servings: id }));
    expect(combine(all, (a, b) => (a.servings > b.servings ? a : b))?.title).toBe("r3");
  });

  test("a collection of its own, and a closure given an associated type none of Apple's is given", () => {
    const shelf = Shelf([1n, 2n, 3n].map((id) => Recipe({ id, title: `r${id}` })));
    const seen: string[][] = [];
    halves(shelf, (half) => {
      const titlesOfHalf: string[] = [];
      half.forEach((r) => {
        titlesOfHalf.push(r.title);
      });
      seen.push(titlesOfHalf);
    });
    expect(seen).toEqual([["r1"], ["r2", "r3"]]);
  });

  test("a view of its own among Apple's, with content written here", () => {
    const row = RecipeRow(Recipe({ id: 1, title: "Soup" }), () => Text("4"));
    expect(measureView(VStack({ spacing: 0 }, () => [row, row]))).toEqual([300, 80]);
  });

  test("what it adds to other modules' types", () => {
    expect(asSwift("quiet").shouted()).toBe("QUIET!");
    expect(measureView(Text("a").boxed(42))).toEqual([42, 42]);
    expect(equal(Color.kitchen, Color({ red: 1, green: 0.5, blue: 0 }))).toBe(true);
  });

  test("key paths", () => {
    const recipes = [3n, 1n].map((id) => Recipe({ id, title: `r${id}` }));
    expect(titles(recipes, keyPath(Recipe, "title"))).toBe("r3 r1");
  });

  test("a library that uses another", () => {
    const soup = Recipe({ id: 1, title: "Soup" });
    expect(Menu([soup]).book.first().title).toBe("Soup");
    expect(soup.doubled().servings).toBe(8);
  });
});
