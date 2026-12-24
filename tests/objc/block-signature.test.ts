import { describe, expect, test } from "bun:test";
import {
  resolveBlockSignature,
  describeBlockResolution,
} from "tswift/internal/objc/block-signature";
import { objc } from "tswift/objc";

objc.import("Foundation");

describe("resolveBlockSignature precedence", () => {
  test("level 1 — the SDK declaration wins", () => {
    const r = resolveBlockSignature({
      owner: "NSArray",
      selector: "enumerateObjectsUsingBlock:",
      classMethod: false,
      paramIndex: 0,
      // A caller descriptor is supplied AND deliberately wrong; the SDK
      // declaration must still win, per the section's precedence list.
      descriptor: { returns: { kind: "bool" }, params: [] },
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("unreachable");
    expect(r.source).toBe("sdk-declaration");
    expect(r.signature.returns).toEqual({ kind: "void" });
    expect(r.signature.params).toHaveLength(3);
  });

  test("level 2 — a complete runtime encoding is used when no declaration exists", () => {
    const r = resolveBlockSignature({
      owner: "NoSuchClass",
      selector: "doThing:",
      classMethod: false,
      paramIndex: 0,
      encoding: "v24@0:8@?<v@?q>16",
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("unreachable");
    expect(r.source).toBe("runtime-encoding");
    expect(r.signature.returns).toEqual({ kind: "void" });
    expect(r.signature.params).toEqual([{ kind: "int", bits: 64, signed: true }]);
  });

  test("level 3 — an explicit caller descriptor is used when neither is available", () => {
    const sig = { returns: { kind: "void" } as const, params: [{ kind: "bool" } as const] };
    const r = resolveBlockSignature({
      owner: "NoSuchClass",
      selector: "doThing:",
      classMethod: false,
      paramIndex: 0,
      encoding: "v24@0:8@?16",
      descriptor: sig,
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("unreachable");
    expect(r.source).toBe("caller-descriptor");
    expect(r.signature).toEqual(sig);
  });

  test("level 4 — a structured unsupported result, never a guess", () => {
    const r = resolveBlockSignature({
      owner: "NoSuchClass",
      selector: "_privateThing:",
      classMethod: false,
      paramIndex: 0,
      encoding: "v24@0:8@?16",
    });
    expect(r.kind).toBe("unsupported");
    if (r.kind !== "unsupported") throw new Error("unreachable");
    expect(r.reason).toBe("no-signature-available");
    expect(r.selector).toBe("_privateThing:");
    expect(r.paramIndex).toBe(0);
    expect(describeBlockResolution(r)).toContain("_privateThing:");
  });

  test("a recovered signature containing a type with no encoding is unsupported, not approximated", () => {
    const r = resolveBlockSignature({
      owner: "NoSuchClass",
      selector: "doThing:",
      classMethod: false,
      paramIndex: 0,
      descriptor: { returns: { kind: "void" }, params: [{ kind: "unknown", encoding: "~" }] },
    });
    expect(r.kind).toBe("unsupported");
    if (r.kind !== "unsupported") throw new Error("unreachable");
    expect(r.reason).toBe("unrepresentable-type");
    expect(r.detail).toContain("no encoding");
  });
});

describe("inherited selectors resolve against the receiver's own ancestry", () => {
  test("NSMutableSet gets NSSet's two-parameter block, not NSArray's three", () => {
    // Both NSArray and NSSet declare `enumerateObjectsUsingBlock:`, with
    // DIFFERENT block signatures — NSArray passes an index, NSSet does not.
    // NSMutableSet declares neither; it inherits from NSSet. Picking the first
    // indexed declarer would build a 4-argument callback for a 3-register call.
    const r = resolveBlockSignature({
      owner: "NSMutableSet",
      selector: "enumerateObjectsUsingBlock:",
      classMethod: false,
      paramIndex: 0,
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("unreachable");
    expect(r.signature.params.map((p) => p.kind)).toEqual(["object", "pointer"]);
  });

  test("NSMutableArray still gets NSArray's three-parameter block", () => {
    const r = resolveBlockSignature({
      owner: "NSMutableArray",
      selector: "enumerateObjectsUsingBlock:",
      classMethod: false,
      paramIndex: 0,
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("unreachable");
    expect(r.signature.params.map((p) => p.kind)).toEqual(["object", "int", "pointer"]);
  });

  test("a class the runtime does not know, whose declarers disagree, is ambiguous rather than guessed", () => {
    const r = resolveBlockSignature({
      owner: "NotALoadedClass",
      selector: "enumerateObjectsUsingBlock:",
      classMethod: false,
      paramIndex: 0,
    });
    expect(r.kind).toBe("unsupported");
    if (r.kind !== "unsupported") throw new Error("unreachable");
    expect(r.reason).toBe("ambiguous-declaration");
    expect(r.detail).toContain("NSArray");
    expect(r.detail).toContain("NSSet");
  });
});

test("a block type with a name, and structs in blocks", () => {
  const named = resolveBlockSignature({
    owner: "NSMutableArray",
    selector: "sortUsingComparator:",
    classMethod: false,
    paramIndex: 0,
  });
  expect(named).toMatchObject({
    kind: "resolved",
    signature: {
      returns: { kind: "int", bits: 64, signed: true },
      params: [{ kind: "object" }, { kind: "object" }],
    },
  });
  const range = resolveBlockSignature({
    owner: "NSIndexSet",
    selector: "enumerateRangesUsingBlock:",
    classMethod: false,
    paramIndex: 0,
  });
  expect(range).toMatchObject({
    signature: {
      params: [
        { kind: "struct", layout: { name: "_NSRange", fields: ["uint64", "uint64"] } },
        { kind: "pointer" },
      ],
    },
  });
});
