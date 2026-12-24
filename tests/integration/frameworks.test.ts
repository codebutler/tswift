/** Something real from each framework that SwiftUI's own tests do not reach. */
import { expect, test } from "bun:test";
import { PhotosPicker } from "tswift/_PhotosUI_SwiftUI";
import { Just } from "tswift/Combine";
import { SHA256, SymmetricKeySize } from "tswift/CryptoKit";
import { Date as SwiftDate, UUID } from "tswift/Foundation";
import { Animation, EnvironmentValues, Text, Toggle, withAnimation } from "tswift/SwiftUI";
import { UTType } from "tswift/UniformTypeIdentifiers";
import { swift } from "tswift/internal/swiftui/swift";
import { bind, Observable, View } from "tswift/internal/swiftui/view";
import { mounted } from "../helpers/mounted";

test("CryptoKit hashes", () => {
  const bytes = swift.array(swift.types.nominal("Swift.UInt8", []), [
    ...new TextEncoder().encode("abc"),
  ]);
  const digest = SHA256.hash({ data: bytes as never }) as { readonly description: string };
  expect(digest.description).toBe(
    "SHA256 digest: " +
      new Bun.CryptoHasher("sha256")
        .update("abc")
        .digest("hex"),
  );
  expect(Number(SymmetricKeySize.bits256.bitCount)).toBe(256);
  expect(Number(SymmetricKeySize({ bitCount: 64 }).bitCount)).toBe(64);
});

test("Foundation makes identifiers and dates", () => {
  expect(UUID().uuidString).toMatch(/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/);
  expect(UUID().uuidString).not.toBe(UUID().uuidString);
  expect(SwiftDate({ timeIntervalSince1970: 1e9 }).timeIntervalSince1970).toBe(1e9);
  expect(SwiftDate.distantFuture.timeIntervalSince1970).toBeGreaterThan(6e10);
});

test("a kind of file says what it is", () => {
  expect(UTType.plainText.identifier).toBe("public.plain-text");
  expect(UTType({ filenameExtension: "md" })!.conforms({ to: UTType.text })).toBe(true);
});

test("Combine gives a value to who asks for it", () => {
  const got: unknown[] = [];
  const cancellable = Just(42n).sink({
    receiveValue: (value) => {
      got.push(value);
    },
  });
  expect(got.map(Number)).toEqual([42]);
  cancellable.cancel();
});

test("a photo picker is drawn", () => {
  const shown = mounted(
    PhotosPicker({ selection: { value: null } }, () => Text({ verbatim: "Choose" })),
  );
  expect(shown.view.fittingSize.width).toBeGreaterThan(20);
  expect(
    shown
      .drawn()
      .some((byte) => byte !== 0),
  ).toBe(true);
  shown.close();
});

test("the environment has SwiftUI's defaults", () => {
  const values = EnvironmentValues();
  expect(values.isEnabled).toBe(true);
  expect(values.lineLimit).toBeNull();
});

test("withAnimation runs the change at once and gives what it returns", () => {
  let runs = 0;
  expect(withAnimation(Animation.easeInOut, () => ++runs) as unknown).toBe(1);
  expect(runs).toBe(1);
});

test("a toggle is drawn as the model says, whichever way it changes", () => {
  class Switch extends Observable {
    on = false;
  }
  const model = new Switch();
  class Bound extends View {
    body() {
      return Toggle("Enable", { isOn: bind(model, "on") });
    }
  }
  const shown = mounted(new Bound(), { width: 120, height: 30 });
  const off = shown.drawn();
  model.on = true;
  const on = shown.drawn();
  model.on = false;
  const offAgain = shown.drawn();
  shown.close();
  const fixed = mounted(Toggle("Enable", { isOn: { value: true } }), { width: 120, height: 30 });
  const alwaysOn = fixed.drawn();
  fixed.close();
  expect(Buffer.compare(off, on)).not.toBe(0);
  expect(Buffer.compare(on, alwaysOn)).toBe(0);
  expect(Buffer.compare(off, offAgain)).toBe(0);
});
