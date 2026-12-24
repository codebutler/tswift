/** Classes written in TypeScript that extend one of Swift's, and override what
 *  only Swift can call. */
import { describe, expect, test } from "bun:test";
import { JSONEncoder } from "tswift/Foundation";
import type { Data } from "tswift/Foundation";
import { ManagedBuffer } from "tswift/Swift";
import { asObjC, asSwift } from "tswift";
import { NSHostingView, Text } from "tswift/SwiftUI";
import { NSView } from "tswift/objc/AppKit/NSView";
import { liveObjectCount } from "tswift/internal/objc/subclass";
import { takeCallbackErrors } from "tswift/internal/runtime/cross-thread";
import type { Widened } from "tswift/internal/swiftui/types";
import {
  ClosedLedger,
  KitchenError,
  Knife,
  Ledger,
  LedgerShelf,
  LedgerUse,
  NotOpen,
  PrettyEncoder,
  Tool,
} from "../fixtures/generated/testownlibrary";

const text = (data: Data): string =>
  Buffer.from(data.base64EncodedString(), "base64")
    .toString();

/** Collects until what is asked is so. */
async function collected(done: () => boolean): Promise<boolean> {
  for (let i = 0; i < 40 && !done(); i++) {
    Bun.gc(true);
    await Bun.sleep(5);
  }
  return done();
}

describe("a class that extends one of Swift's", () => {
  test("has its methods called by Swift, and its fields there", () => {
    class Doubling extends Ledger {
      calls = 0;
      #factor = 2n;
      override add(amount: number | bigint, labels?: { times?: number | bigint }) {
        this.calls += 1;
        return BigInt(amount) * BigInt(labels?.times ?? 1) * this.#factor;
      }
    }
    const ledger = new Doubling({ unit: "kg" });
    expect(LedgerUse.add(ledger, 5n)).toBe(30);
    expect([ledger.calls, ledger.unit, ledger.total]).toEqual([1, "kg", 0]);
    expect(ledger).toBeInstanceOf(Doubling);
    expect(ledger).toBeInstanceOf(Ledger);
    // One that Swift made is one too, and `new` makes one as Swift's own `()` does.
    expect(new Ledger({ unit: "kg" })).toBeInstanceOf(Ledger);
    expect(new Ledger({ unit: "kg" })).not.toBeInstanceOf(Doubling);
  });

  test("super is the superclass's own, also in one that it extends in turn", () => {
    class One extends Ledger {
      override add(amount: number | bigint, labels?: { times?: number | bigint }): number | bigint {
        return super.add(BigInt(amount) + 1n, labels);
      }
      override opened() {
        return `one ${super.opened()}`;
      }
    }
    class Two extends One {
      override add(amount: number | bigint, labels?: { times?: number | bigint }) {
        return super.add(BigInt(amount) * 10n, labels);
      }
    }
    const two = new Two({ unit: "kg" });
    expect(LedgerUse.add(two, 5n)).toBe(153);
    expect([two.total, two.opened()]).toEqual([153, "one swift"]);
    expect(LedgerUse.add(new One({ unit: "kg" }), 5n)).toBe(18);
  });

  test("overrides a property, also where Swift changes it in place", () => {
    const seen: string[] = [];
    class Watched extends Ledger {
      override get total(): number | bigint {
        seen.push("get");
        return BigInt(super.total) + 100n;
      }
      override set total(value: number | bigint) {
        seen.push(`set ${value}`);
        super.total = value;
      }
      override get rows() {
        seen.push("rows");
        return super.rows;
      }
      override set rows(value) {
        seen.push("rows=");
        super.rows = value;
      }
    }
    const ledger = new Watched({ unit: "kg" });
    LedgerUse.setTotal(ledger, { to: 5n });
    expect(LedgerUse.total(ledger)).toBe(105);
    expect(seen.splice(0)).toEqual(["set 5", "get"]);
    LedgerUse.appendRow(ledger, "c");
    expect(seen.splice(0)).toEqual(["rows", "rows="]);
    expect(LedgerUse.row(ledger, 2n)).toBe("c");
    // Which reads `rows`. Swift's own `add` does `total += …` as well.
    expect(seen.splice(0)).toEqual(["rows"]);
    expect(LedgerUse.add(ledger, 1n)).toBe(208);
    expect(seen).toEqual(["get", "set 108", "get"]);
  });

  test("one that only reads a property leaves how it is set", () => {
    class Read extends Ledger {
      override get total() {
        return 7;
      }
    }
    const ledger = new Read({ unit: "kg" });
    LedgerUse.setTotal(ledger, { to: 5n });
    expect([LedgerUse.total(ledger), asSwift(ledger, Ledger).total]).toEqual([7, 7]);
    expect(LedgerUse.add(ledger, 1n)).toBe(7);
  });

  test("overrides a property that Swift lends, whatever its size", () => {
    class Lending extends Ledger {
      override get note() {
        return `${super.note} and a text that is longer than a word`;
      }
      override get wide(): [number, number, number, number] {
        const [a, b, c, d] = super.wide;
        return [Number(d), Number(c), Number(b), Number(a)];
      }
    }
    const ledger = new Lending({ unit: "kg" });
    expect(LedgerUse.note(ledger)).toBe("swift and a text that is longer than a word");
    expect(LedgerUse.wide(ledger)).toBe(4321);
    expect(LedgerUse.wide(Ledger({ unit: "kg" }))).toBe(1234);
  });

  test("overrides a subscript, also where Swift changes one element in place", () => {
    class Shouting extends Ledger {
      override subscript(at: unknown) {
        if (typeof at !== "object")
          return (
            super
              .subscript(at as bigint)
              .toUpperCase() as never
          );
        const { tagged, count } = at as { tagged: string; count: number };
        return [tagged, `${count}`] as never;
      }
      override setSubscript(at: unknown, value: unknown) {
        if (typeof at !== "object") super.setSubscript(at as bigint, `<${value as string}>`);
        else this.tags.push([at, [...asArray(value)]]);
      }
      tags: unknown[] = [];
    }
    const ledger = new Shouting({ unit: "kg" });
    expect(LedgerUse.row(ledger, 1n)).toBe("B");
    LedgerUse.extendRow(ledger, 1n, { by: "c" });
    expect(LedgerUse.row(ledger, 1n)).toBe("<BC>");
    // Another one, which is generic: Swift appends to what it is lent.
    class Tagged extends Shouting {
      override subscript(at: unknown) {
        return (
          typeof (at as { tagged: unknown }).tagged === "number"
            ? [2.5]
            : super.subscript(at as bigint)
        ) as never;
      }
    }
    const tagged = new Tagged({ unit: "kg" });
    expect(LedgerUse.tagged(tagged)).toBe('[2.5] ["a", "b"]');
    expect(tagged.tags).toEqual([[{ tagged: "x", count: 2 }, ["x", "2", "y"]]]);
  });

  test("overrides a generic method, whose types Swift says after its arguments", () => {
    const seen: unknown[][] = [];
    class Generic extends Ledger {
      override larger<T>(
        value: T,
        labels: { than: ArrayLike<T> | object; scale: number; isStrict: boolean },
      ): Widened<T> {
        const { than, scale, isStrict } = labels as {
          than: { count: number };
          scale: number;
          isStrict: boolean;
        };
        seen.push([value, than.count, scale, isStrict]);
        return value as Widened<T>;
      }
      override pair<T>(value: T): [T, string] {
        const [same] = super.pair(value);
        return [same as T, "ts"];
      }
    }
    const ledger = new Generic({ unit: "kg" });
    expect(LedgerUse.larger(ledger)).toBe("1 a");
    expect(seen).toEqual([
      [1, 2, 0.5, true],
      ["a", 1, 1.5, false],
    ]);
    expect(LedgerUse.pair(ledger)).toBe('(7, "ts")');
  });

  test("is given what does not fit the registers, and tuples as arrays", () => {
    const seen: unknown[] = [];
    class Many extends Ledger {
      override many(...args: Parameters<Ledger["many"]>) {
        seen.push(...args);
        return super.many(...args);
      }
    }
    expect(LedgerUse.many(new Many({ unit: "kg" }))).toBe(9);
    expect(seen).toEqual([[1, 2, 3, 4, 5], { width: 6, height: 7 }, "eight is a long text", 9]);
  });

  test("can throw, and super can too", () => {
    class Strict extends Ledger {
      override check(amount: number | bigint) {
        return BigInt(amount) > 100n ? super.check(-1n) : BigInt(amount) === 3n;
      }
      override parse(from: string) {
        if (from === "x") throw KitchenError.empty;
        return super.parse(`1${from}`);
      }
    }
    const ledger = new Strict({ unit: "kg" });
    expect([3n, 4n, 101n].map((n) => LedgerUse.check(ledger, n))).toEqual([
      "true",
      "false",
      "threw empty",
    ]);
    expect(["5", "x", "y"].map((s) => LedgerUse.parse(ledger, s))).toEqual([
      "15",
      "threw empty",
      "threw empty",
    ]);
  });

  test("overrides an async method, and waits for super", async () => {
    class Slow extends Ledger {
      override async fetch(...args: Parameters<Ledger["fetch"]>): ReturnType<Ledger["fetch"]> {
        await Bun.sleep(1);
        const [same, count] = await super.fetch(...args);
        if (this.unit === "bad") throw KitchenError.empty;
        return [same, BigInt(count) + 40n];
      }
    }
    expect(await LedgerUse.fetch(new Slow({ unit: "kg" }))).toBe('("k", 42)');
    expect(await LedgerUse.fetch(new Slow({ unit: "bad" }))).toBe("threw empty");
  });

  test("is given closures as functions, and what Swift gives away", () => {
    class Taking extends Ledger {
      kept: unknown = null;
      override each(body: (arg: number | bigint) => string) {
        return [body(5n), "ts"] as never;
      }
      override change(amount: { value: number | bigint }, then: Parameters<Ledger["change"]>[1]) {
        super.change(amount, null);
        amount.value = BigInt(amount.value) * 3n;
        then?.(amount as never);
      }
      override keep(value: Parameters<Ledger["keep"]>[0]) {
        this.kept = value;
        return super.keep(value);
      }
    }
    const ledger = new Taking({ unit: "kg" });
    expect([...asArray(LedgerUse.each(ledger))]).toEqual(["#5", "ts"]);
    // Changed where Swift has it, by each in turn.
    expect(asArray(LedgerUse.change(ledger))).toEqual([60, 6] as never);
    expect(LedgerUse.keep(ledger)).toBe(2);
    expect((ledger.kept as { count: number }).count).toBe(2);
  });

  test("overrides a class's own methods and properties", () => {
    class Named extends Ledger {
      static override kind() {
        return `ts ${super.kind()}`;
      }
      static override get limit() {
        return 99;
      }
    }
    expect(LedgerUse.kind(new Named({ unit: "kg" }))).toBe("ts ledger 99");
    class Same extends Ledger {}
    expect(LedgerUse.kind(new Same({ unit: "kg" }))).toBe("ledger 10");
  });

  test("one of a class that is not generic has its type before there is an object", () => {
    class Mine extends Tool {
      static override kind() {
        return `mine, of ${super.kind()}`;
      }
    }
    expect(typeof Mine.metadata).toBe("bigint");
    expect(Mine.kind()).toBe("mine, of any");
    class Sharper extends Knife {
      override name() {
        return `sharper ${super.name()}`;
      }
    }
    const sharper = new Sharper();
    expect(sharper.use({ on: "bread", times: 2n })).toBe("sharper knife on bread");
    expect([sharper.uses, Sharper.kind()]).toEqual([2, "sharp"]);
    // The getter is of one class, and the setter of the one that extends it.
    class Heavy extends Knife {
      override get weight() {
        return BigInt(super.weight) * 2n;
      }
      override set weight(value: number | bigint) {
        super.weight = BigInt(value) + 1n;
      }
    }
    const heavy = asSwift(new Heavy(), Knife);
    heavy.weight = 10n;
    expect([heavy.weight, heavy.grams]).toEqual([22, 11]);
  });

  test("is the same object when Swift gives it back, and has its fields when Swift made it", () => {
    class Marked extends Ledger {
      mark = "new";
    }
    const shelf = LedgerShelf();
    const ledger = new Marked({ unit: "kg" });
    ledger.mark = "mine";
    shelf.put(ledger);
    expect(shelf.take()).toBe(ledger);
    const other = LedgerUse.another(ledger, "lb");
    expect(other).toBeInstanceOf(Marked);
    expect([other.unit, (other as Marked).mark]).toEqual(["lb", "new"]);
  });

  test("lives as long as Swift has it, and no longer", async () => {
    class Kept extends Ledger {
      secret = 5n;
      override get total() {
        return this.secret;
      }
    }
    // Those of the tests before this one go first.
    await collected(() => liveObjectCount() === 0);
    const before = liveObjectCount();
    const shelf = LedgerShelf();
    (() => {
      for (let i = 0; i < 50; i++) shelf.put(new Kept({ unit: "kg" }));
    })();
    await collected(() => false);
    expect(shelf.total()).toBe(250);
    expect(liveObjectCount()).toBe(before + 50);
    (() => {
      while (shelf.take() !== null) {
        /* let go */
      }
    })();
    expect(await collected(() => liveObjectCount() === before)).toBe(true);
  });

  test("there can be any number of them, each with its own code", () => {
    // A page has the code of 512.
    const made = Array.from({ length: 600 }, (_, i) => {
      class Numbered extends Ledger {
        override add() {
          return BigInt(i);
        }
        override opened() {
          return `${i}`;
        }
      }
      return new Numbered({ unit: "kg" });
    });
    expect(made.map((ledger) => Number(LedgerUse.add(ledger, 1n)))).toEqual(made.map((_, i) => i));
    expect(asSwift(made[599]!, Ledger).opened()).toBe("599");
  });

  test("one that has no initializer cannot be extended", () => {
    // @ts-expect-error TypeScript knows.
    class Buffer extends ManagedBuffer {}
    expect(() => new Buffer()).toThrow("Swift.ManagedBuffer has no function init");
  });

  test("does what its superclass does once its fields are gone", async () => {
    let calls = 0;
    class Closing extends Ledger {
      override opened() {
        calls += 1;
        return "ts";
      }
      override get total() {
        calls += 1;
        return 5;
      }
    }
    await collected(() => liveObjectCount() === 0);
    const before = liveObjectCount();
    LedgerUse.takeFarewells();
    (() => {
      const closing = new Closing({ unit: "kg" });
      closing.opened();
    })();
    expect(calls).toBe(1);
    expect(await collected(() => liveObjectCount() === before)).toBe(true);
    // From its `deinit`.
    expect(asArray(LedgerUse.takeFarewells())).toEqual(["swift 0"]);
    expect(calls).toBe(1);
  });

  test("runs on the JavaScript thread, whichever calls", async () => {
    class Counting extends Ledger {
      override add(amount: number | bigint) {
        return BigInt(amount) + 41n;
      }
    }
    expect(await LedgerUse.onAnotherThread(new Counting({ unit: "kg" }))).toBe(42);
  });

  test("an error from what cannot throw is printed, and Swift gets zero", () => {
    class Failing extends Ledger {
      override add(): number {
        throw new Error("not today");
      }
    }
    takeCallbackErrors();
    expect(LedgerUse.add(new Failing({ unit: "kg" }), 1n)).toBe(0);
    expect(takeCallbackErrors().map(String)).toEqual(["Error: not today"]);
  });

  test("what cannot be overridden says why", () => {
    const making = (cls: new (labels: { unit: string }) => object) => () => new cls({ unit: "kg" });
    class Resetting extends Ledger {
      override reset() {
        /* not open */
      }
    }
    expect(making(Resetting)).toThrow("'reset' of testownlibrary.Ledger is not open");
    class Closed extends ClosedLedger {
      override opened() {
        return "ts";
      }
    }
    expect(() => new Closed({ unit: 1n })).toThrow(
      "'opened' of testownlibrary.ClosedLedger is not open",
    );
    class Joining extends Tool {
      join() {
        return 0;
      }
    }
    expect(() => new Joining()).toThrow(
      "'join' of testownlibrary.Tool cannot be overridden: two arguments labelled part",
    );
    // The object that Swift made for each is not kept.
    LedgerUse.takeFarewells();
    expect(making(Resetting)).toThrow("not open");
    expect(asArray(LedgerUse.takeFarewells())).toEqual(["swift 0"]);
    class Gathering extends Ledger {
      override async gather() {
        await Bun.sleep(0);
        return 1;
      }
    }
    expect(making(Gathering)).toThrow(
      "cannot be overridden: it is async, and takes more than there are registers for",
    );
    // A field is there only when `new` has returned from what it extends, so the
    // error comes right after.
    const hiding = Bun.spawnSync([
      process.execPath,
      "-e",
      `
      import { Ledger } from "./tests/fixtures/generated/testownlibrary";
      class Hiding extends Ledger { total = 5; }
      new Hiding({ unit: "kg" });
    `,
    ]);
    expect(hiding.stderr.toString()).toContain(
      "'total' is a property of testownlibrary.Ledger, which a field of Hiding would hide: override it with 'get total()'",
    );
    class Method extends Ledger {}
    Object.defineProperty(Method.prototype, "total", { value: () => 5 });
    expect(making(Method)).toThrow("'total' is a property: override it with 'get total()'");
    class Property extends Ledger {}
    Object.defineProperty(Property.prototype, "add", { get: () => 5 });
    expect(making(Property)).toThrow("'add' is a method: override it with one");
    expect(() => Reflect.construct(NotOpen as never, [], class {})).toThrow(
      "testownlibrary.NotOpen is not open",
    );
    // Its own, as Swift's has another name for what it takes.
    class Adding extends Ledger {
      ours() {
        return `${this.unit}!`;
      }
    }
    expect(new Adding({ unit: "kg" }).ours()).toBe("kg!");
  });

  test("can extend one of Apple's, or one that extends it", () => {
    class Quoting extends JSONEncoder {
      used = 0;
      override encode(value: unknown): Data {
        this.used += 1;
        return super.encode([value] as never);
      }
    }
    const quoting = new Quoting();
    expect(text(quoting.encode([1n, 2n]))).toBe("[[1,2]]");
    expect(quoting.used).toBe(1);
    class Indented extends PrettyEncoder {
      override get outputFormatting() {
        return super.outputFormatting;
      }
      override set outputFormatting(value) {
        super.outputFormatting = value;
        this.changes += 1;
      }
      declare changes: number;
    }
    const indented = new Indented();
    indented.changes = 0;
    // Swift's override sets it before it encodes.
    expect(text(indented.encode([1n]))).toBe("[\n  1\n]");
    expect(indented.changes).toBe(1);
  });

  test("overrides Swift's members and Objective-C's in one class", () => {
    class Host extends asObjC(NSHostingView, NSView) {
      flips = 0;
      override get firstTextLineCenter() {
        return 12.5;
      }
      override get isFlipped() {
        this.flips += 1;
        return super.isFlipped;
      }
    }
    const host = new Host({ rootView: Text("Hello") });
    expect(asSwift(host, NSHostingView).firstTextLineCenter).toBe(12.5);
    host.frame = [0, 0, 50, 50];
    expect(host.isFlipped).toBe(true);
    expect(host.flips).toBeGreaterThan(0);
    expect(host.isKindOfClass(NSView)).toBe(true);
    expect(host.safeAreaRegions).toBeDefined();
  });
});

function asArray(value: unknown): string[] {
  const list = value as { readonly count: number; subscript(i: bigint): string };
  return Array.from({ length: Number(list.count) }, (_, i) => list.subscript(BigInt(i)));
}
