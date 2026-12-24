/** Imported types under the names symbols use, as the Swift compiler sees them. */
import { beforeAll, describe, expect, test } from "bun:test";
import { loadImportedModules, type ImportedNames } from "tswift/internal/codegen/imported-names";

describe.if(process.platform === "darwin")("imported names", () => {
  let names: ImportedNames;
  beforeAll(async () => {
    names = await loadImportedModules([
      "CoreGraphics",
      "CoreFoundation",
      "Foundation",
      "MapKit",
      "ObjectiveC",
    ]);
  }, 120_000);

  test("a Core Foundation class keeps its Ref", () => {
    expect(names.swiftName("__C.CGPathRef")).toBe("CoreGraphics.CGPath");
    expect(names.swiftName("__C.CGMutablePathRef")).toBe("CoreGraphics.CGMutablePath");
    expect(names.kind("__C.CGPathRef")).toBe("foreign");
  });

  test("a renamed class, struct and nested type", () => {
    expect(names.swiftName("__C.NSBundle")).toBe("Foundation.Bundle");
    expect(names.kind("__C.NSBundle")).toBe("class");
    expect(names.swiftName("__C.NSNotificationName")).toBe("Foundation.NSNotification.Name");
    expect(names.swiftName("__C.MKMapItemIdentifier")).toBe("MapKit.MKMapItem.Identifier");
    expect(names.kind("__C.CGRect")).toBe("struct");
  });

  test("NSObject is a class, and a protocol of the same name", () => {
    expect(names.kind("__C.NSObject")).toBe("class");
    expect(names.swiftName("__C.NSObject")).toBe("ObjectiveC.NSObject");
    expect(names.swiftName("__C.NSObject", true)).toBe("ObjectiveC.NSObjectProtocol");
  });

  test("the associated types a protocol names, in order", () => {
    expect(names.primary("s:10Foundation11FormatStyleP")).toEqual(["FormatInput", "FormatOutput"]);
    expect(names.primary("s:10Foundation12DataProtocolP")).toBeUndefined();
  });

  test("a type the module declares in Swift is not imported", () => {
    expect(names.kind("Foundation.URL")).toBeUndefined();
    expect(names.kind("__C.URL")).toBeUndefined();
  });
});
