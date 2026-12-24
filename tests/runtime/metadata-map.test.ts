import { expect, test } from "bun:test";
import { entry, MetadataMap } from "tswift/internal/runtime/metadata-map";
import { Generics } from "tswift/internal/runtime/swift-types";

test("a list of types is told from its beginning, its order and none at all", () => {
  const map = new MetadataMap<string>();
  map.set([1n, 2n], "both");
  expect([
    map.get([1n, 2n]),
    map.get([1n]),
    map.get([2n, 1n]),
    map.get([1n, 2n, 3n]),
    map.get([]),
  ]).toEqual(["both", undefined, undefined, undefined, undefined]);
  map.set([], "none");
  map.set([1n], "one");
  expect([map.get([]), map.get([1n]), map.get([1n, 2n])]).toEqual(["none", "one", "both"]);
});

test("an entry is made once, also when it is null", () => {
  const map = new Map<string, number | null>();
  let made = 0;
  const get = (): number | null =>
    entry(map, "a", () => {
      made++;
      return null;
    });
  expect([get(), get(), made]).toEqual([null, null, 1]);
});

test("generic parameters count what is open, and a copy is its own", () => {
  const generics = new Generics([1, 2]);
  generics.set(1, 0, 5n);
  generics.set(1, 0, 6n);
  const copy = generics.copy();
  copy.set(0, 0, 7n);
  expect([generics.open, generics.all, copy.open, copy.all]).toEqual([
    2,
    [0n, 5n, 0n],
    1,
    [7n, 5n, 0n],
  ]);
});
