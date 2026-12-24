import { describe, test, expect } from "bun:test";
import { parseEncoding } from "tswift/internal/objc/encoding";

describe("ObjC type encoding parser", () => {
  test("void return, no args", () => {
    // v16@0:8 → void (self, _cmd)
    const sig = parseEncoding("v16@0:8");
    expect(sig.returnType).toBe("void");
    expect(sig.args.length).toBe(0);
  });

  test("object return, one object arg", () => {
    // @24@0:8@16 → id (self, _cmd, id)
    const sig = parseEncoding("@24@0:8@16");
    expect(sig.returnType).toBe("object");
    expect(sig.args).toEqual(["object"]);
  });

  test("void return, double arg", () => {
    // v24@0:8d16 → void (self, _cmd, double)
    const sig = parseEncoding("v24@0:8d16");
    expect(sig.returnType).toBe("void");
    expect(sig.args).toEqual(["double"]);
  });

  test("CGRect struct arg", () => {
    const sig = parseEncoding("@68@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16Q48Q56B64");
    expect(sig.returnType).toBe("object");
    expect(sig.args[0]).toBe("CGRect");
    expect(sig.args[1]).toBe("uint64");
    expect(sig.args[2]).toBe("uint64");
    expect(sig.args[3]).toBe("bool");
  });

  test("bool return", () => {
    const sig = parseEncoding("B16@0:8");
    expect(sig.returnType).toBe("bool");
  });

  test("selector arg", () => {
    const sig = parseEncoding("v24@0:8:16");
    expect(sig.args).toEqual(["selector"]);
  });

  test("int arg", () => {
    const sig = parseEncoding("v24@0:8i16");
    expect(sig.args).toEqual(["int32"]);
  });

  test("long long arg", () => {
    const sig = parseEncoding("v24@0:8q16");
    expect(sig.args).toEqual(["int64"]);
  });

  test("float return", () => {
    const sig = parseEncoding("f16@0:8");
    expect(sig.returnType).toBe("float");
  });

  test("const char* is text, char* only an address", () => {
    const sig = parseEncoding("r*32@0:8r*16*24");
    expect([sig.returnType, ...sig.args]).toEqual(["cstring", "cstring", "pointer"]);
  });

  test("pointer arg", () => {
    const sig = parseEncoding("v24@0:8^v16");
    expect(sig.args).toEqual(["pointer"]);
  });

  test("class return", () => {
    const sig = parseEncoding("#16@0:8");
    expect(sig.returnType).toBe("class");
  });

  test("CGSize struct return", () => {
    const sig = parseEncoding("{CGSize=dd}16@0:8");
    expect(sig.returnType).toBe("CGSize");
  });

  test("multiple args", () => {
    // v32@0:8@16B24 → void (self, _cmd, id, bool)
    const sig = parseEncoding("v32@0:8@16B24");
    expect(sig.returnType).toBe("void");
    expect(sig.args).toEqual(["object", "bool"]);
  });
});

describe("struct field extraction", () => {
  test("CGRect has 4 double fields", () => {
    const sig = parseEncoding("@68@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16Q48Q56B64");
    expect(sig.structArgs).toBeDefined();
    expect(sig.structArgs!.get(0)).toEqual({
      name: "CGRect",
      fields: ["double", "double", "double", "double"],
      offsets: [0, 8, 16, 24],
      size: 32,
      alignment: 8,
    });
  });

  test("CGPoint has 2 double fields", () => {
    const sig = parseEncoding("v24@0:8{CGPoint=dd}16");
    expect(sig.structArgs!.get(0)).toEqual({
      name: "CGPoint",
      fields: ["double", "double"],
      offsets: [0, 8],
      size: 16,
      alignment: 8,
    });
  });

  test("CGSize has 2 double fields", () => {
    const sig = parseEncoding("v24@0:8{CGSize=dd}16");
    expect(sig.structArgs!.get(0)).toEqual({
      name: "CGSize",
      fields: ["double", "double"],
      offsets: [0, 8],
      size: 16,
      alignment: 8,
    });
  });

  test("struct return captures field info", () => {
    const sig = parseEncoding("{CGRect={CGPoint=dd}{CGSize=dd}}16@0:8");
    expect(sig.structReturn).toEqual({
      name: "CGRect",
      fields: ["double", "double", "double", "double"],
      offsets: [0, 8, 16, 24],
      size: 32,
      alignment: 8,
    });
  });

  test("no structArgs when no structs", () => {
    const sig = parseEncoding("v24@0:8@16");
    expect(sig.structArgs).toBeUndefined();
  });

  test("struct with int fields", () => {
    const sig = parseEncoding("v24@0:8{NSRange=QQ}16");
    expect(sig.structArgs!.get(0)).toEqual({
      name: "NSRange",
      fields: ["uint64", "uint64"],
      offsets: [0, 8],
      size: 16,
      alignment: 8,
    });
  });
});

test("what an encoding leaves out", () => {
  // A small one after a large one, and a struct inside another with its own padding.
  expect(parseEncoding("v@:{a=Cis{?=ic}c}").structArgs!.get(0)).toMatchObject({
    offsets: [0, 4, 8, 12, 16, 20],
    size: 24,
    alignment: 4,
  });
  expect(parseEncoding("v@:{u=(?=id)}").approximate).toBe(true);
  expect(parseEncoding("{?=[4]}@:").approximate).toBe(true);
  expect(parseEncoding("v@:{vec2=}").approximate).toBe(true);
  expect(parseEncoding("v@:[4{a=[2]}]").approximate).toBeUndefined();
  // A pointer is one whatever it points to.
  expect(parseEncoding("v@:^{u=(?=id)}{p=^{b=b3}i}").approximate).toBeUndefined();
});
