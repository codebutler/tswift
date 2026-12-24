/** What Objective-C headers declare, as Clang reads them. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blockTypes,
  encodingOf,
  readDeclarations,
  sdkDeclarations,
  type Declarations,
  type HeaderType,
} from "tswift/internal/objc/declarations";
import { RESULT } from "tswift/internal/objc/encoding";

const dir = mkdtempSync(join(tmpdir(), "declarations-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function framework(
  name: string,
  header: string,
  extra: Readonly<Record<string, string>> = {},
): void {
  const headers = join(dir, `${name}.framework/Headers`);
  mkdirSync(headers, { recursive: true });
  mkdirSync(join(dir, `${name}.framework/Modules`));
  writeFileSync(
    join(dir, `${name}.framework/Modules/module.modulemap`),
    `framework module ${name} { umbrella header "${name}.h" }\n`,
  );
  for (const [file, text] of Object.entries({ [`${name}.h`]: header, ...extra }))
    writeFileSync(join(headers, file), text);
}

let all: Declarations;
const own = (owner: string): string[][] =>
  all.methods
    .filter((d) => d.owner === owner)
    .map((d) => [d.selector, ...d.types.map(encodingOf)]);
const typesOf = (owner: string, selector: string): readonly HeaderType[] =>
  all.methods.find((d) => d.owner === owner && d.selector === selector)!.types;

beforeAll(async () => {
  framework(
    "Sample",
    `#import <Foundation/Foundation.h>
#define SAMPLE_EXPORT __attribute__((visibility("default")))
typedef NSString *SampleName NS_TYPED_ENUM;
typedef NS_ENUM(NSInteger, SampleMode) { SampleModeA };
typedef NS_OPTIONS(uint8_t, SampleFlags) { SampleFlagsA = 1 };
typedef void (^SampleHandler)(NSData * _Nullable, NSError * _Nullable);
SAMPLE_EXPORT @interface Sample<__covariant Item> : NSObject <NSCopying>
@property (nonatomic, copy, nullable) SampleHandler handler API_AVAILABLE(macos(11.0));
@property (class, readonly) BOOL ready;
@property (getter=isOpen, setter=putOpen:) BOOL open;
- (void)each:(void (NS_NOESCAPE ^)(Item item, NSUInteger index, BOOL *stop))block;
- (void)scalars:(int8_t)a b:(uint16_t)b c:(SampleMode)c d:(SampleFlags)d e:(CGFloat)e f:(float)f;
- (nullable Class)pointers:(const char *)a b:(void *)b c:(SEL)c d:(void (*)(int))d e:(SampleName)e f:(Class<NSCoding>)f g:(id<NSCoding>)g;
- (void)frame:(NSRange)range :(int)unnamed;
+ (instancetype)nested:(void (^)(void (^done)(BOOL ok)))block, ...;
#if TARGET_OS_IPHONE
- (void)phone;
#endif
@end
@interface Sample (More)
- (void)more;
@end
@protocol SampleDelegate, Unseen;
@protocol SampleDelegate <NSObject>
@optional
- (void)sampleDidEnd;
@end
#define DECLARE(name) - (void)name;
@interface Made : NSObject
DECLARE(fromMacro)
@end
NS_ASSUME_NONNULL_BEGIN
@protocol SampleItem <NSCopying, SampleDelegate>
@property (readonly) NSString *title;
@end
@interface SampleList<Key, Item> : Sample<Item>
@property (copy, nullable) NSArray<Item> *items;
@property (class, readonly, strong) SampleList *shared;
+ (instancetype)list;
- (nullable instancetype)initWithName:(SampleName)name;
- (NSDictionary<Key, NSArray<__kindof Sample *> *> *)groups;
- (nullable id<SampleItem>)first;
- (id)anything;
- (null_unspecified Item)unsaid;
- (void)load:(void (^)(Sample *_Nullable found, NSError *_Nullable))done;
@end
NS_ASSUME_NONNULL_END
@interface SampleList (Conforms) <SampleItem>
@end
`,
    { "Apart.h": "@interface Apart : NSObject\n- (void)apart;\n@end\n" },
  );
  framework("Outer", "#import <Outer/Passes.h>\n#import <Outer/Says.h>\n", {
    "Passes.h": "#import <Sample/Apart.h>\n#define OUTER 1\n",
    "Says.h":
      "#import <Sample/Sample.h>\nextern int outer;\n@interface Made (Outer) <SampleItem>\n@end\n@interface SampleList (Outer) <SampleItem>\n@end\n",
  });
  all = await readDeclarations([dir]);
}, 60_000);

describe("a header", () => {
  test("has every method of a class with its types, properties' accessors too", () => {
    expect(own("Sample")).toEqual(
      expect.arrayContaining([
        ["-handler", "@?<v@?@@>"],
        ["-setHandler:", "v", "@?<v@?@@>"],
        ["+ready", "B"],
        ["-isOpen", "B"],
        ["-putOpen:", "v", "B"],
        ["-each:", "v", "@?<v@?@Q^v>"],
        ["-scalars:b:c:d:e:f:", "v", "c", "S", "q", "C", "d", "f"],
        ["-pointers:b:c:d:e:f:g:", "#", "*", "^v", ":", "^v", "@", "#", "@"],
        ["-frame::", "v", "{_NSRange=QQ}", "i"],
        ["+nested:", "@", "@?<v@?@?<v@?B>>"],
        ["-more", "v"],
      ]),
    );
    expect(own("Sample")).toHaveLength(11);
  });

  test("has what a macro declares, and protocols", () => {
    expect(own("Made")).toEqual([["-fromMacro", "v"]]);
    expect(own("SampleDelegate")).toEqual([["-sampleDidEnd", "v"]]);
    expect(own("Unseen")).toEqual([]);
  });

  test("the framework's main one does not include counts, and says where it is", () => {
    expect(all.methods.find((d) => d.owner === "Apart")).toMatchObject({
      selector: "-apart",
      framework: "Sample",
    });
    expect(
      all.methods.find((d) => d.owner === "NSObject" && d.selector === "-init")!.framework,
    ).toBeNull();
  });

  test("says of an object its class, what is in it, its protocols, and whether it can be nil", () => {
    expect(typesOf("SampleList", "-items")).toEqual([
      { object: "NSArray", args: [{ parameter: "Item" }], nullable: true },
    ]);
    expect(typesOf("SampleList", "-groups")).toEqual([
      {
        object: "NSDictionary",
        nullable: false,
        args: [{ parameter: "Key" }, { object: "NSArray", args: [{ object: "Sample" }] }],
      },
    ]);
    expect(typesOf("SampleList", "-first")).toEqual([
      { object: "id", protocols: ["SampleItem"], nullable: true },
    ]);
    expect(typesOf("SampleList", "-anything")).toEqual([{ object: "id", nullable: false }]);
    expect(typesOf("Sample", "-pointers:b:c:d:e:f:g:")[5]).toEqual({ object: "NSString" });
  });

  test("tells the receiver's own class from any object, and a parameter of a class from both", () => {
    expect(typesOf("SampleList", "+list")).toEqual([{ object: "instancetype", nullable: false }]);
    expect(typesOf("SampleList", "-initWithName:")).toEqual([
      { object: "instancetype", nullable: true },
      { object: "NSString", nullable: false },
    ]);
    expect(typesOf("SampleList", "-unsaid")).toEqual([{ parameter: "Item" }]);
  });

  test("says what a block is given", () => {
    expect(typesOf("SampleList", "-load:")).toEqual([
      "v",
      {
        block: ["v", { object: "Sample", nullable: true }, { object: "NSError", nullable: true }],
        nullable: false,
      },
    ]);
  });

  test("has the properties, with the names of what reads and sets them", () => {
    const of = (owner: string): unknown[] =>
      all.properties
        .filter((p) => p.owner === owner)
        .map(({ getter, setter }) => [getter, setter]);
    expect(of("Sample")).toEqual([
      ["-handler", "setHandler:"],
      ["+ready", null],
      ["-isOpen", "putOpen:"],
    ]);
    expect(of("SampleItem")).toEqual([["-title", null]]);
  });

  test("has the classes: what they inherit, conform to and are generic over", () => {
    expect(all.classes.get("SampleList")).toEqual({
      superclass: "Sample",
      inherits: ["Item"],
      parameters: ["Key", "Item"],
      protocols: ["SampleItem"],
      framework: "Sample",
    });
    expect(all.classes.get("Sample")).toMatchObject({
      superclass: "NSObject",
      parameters: ["Item"],
      protocols: ["NSCopying"],
    });
    expect(all.classes.get("NSObject")).toMatchObject({
      superclass: null,
      protocols: ["NSObject"],
    });
    expect(all.protocols.get("SampleItem")).toEqual({
      protocols: ["NSCopying", "SampleDelegate"],
      framework: "Sample",
    });
    expect(all.protocols.has("Unseen")).toBe(false);
  });

  test("says which protocols only another framework says a class conforms to", () => {
    expect(all.classes.get("Made")).toMatchObject({
      protocols: ["SampleItem"],
      adopted: { SampleItem: "Outer" },
    });
  });

  test("that only includes another framework's passes on what that declares", () => {
    expect(all.passedOn).toEqual(new Map([["Outer", ["Apart"]]]));
  });

  test("says which methods of a protocol may be missing", () => {
    expect(all.methods.find((d) => d.selector === "-sampleDidEnd")!.optional).toBe(true);
    expect(all.methods.find((d) => d.owner === "SampleItem")!.optional).toBe(false);
  });
});

function alone(name: string, header: string): string {
  const root = mkdtempSync(join(dir, "alone-"));
  mkdirSync(join(root, `${name}.framework/Headers`), { recursive: true });
  mkdirSync(join(root, `${name}.framework/Modules`));
  writeFileSync(
    join(root, `${name}.framework/Modules/module.modulemap`),
    `framework module ${name} { umbrella header "${name}.h" }\n`,
  );
  writeFileSync(join(root, `${name}.framework/Headers/${name}.h`), header);
  return root;
}

test("a header Clang cannot read is an error, not a class that is not there", async () => {
  const bad = alone(
    "Bad",
    "#import <Foundation/Foundation.h>\n@interface Bad : NSObject\n- (void)f:(NoSuchType)a;\n@end\n",
  );
  await expect(readDeclarations([bad])).rejects.toThrow("Bad.h:3: expected a type");
});

test("so is a header that includes one there is not, which would hide what follows", async () => {
  const missing = alone("Missing", "#import <Missing/NotThere.h>\n");
  const after = alone(
    "Zlast",
    "#import <Foundation/Foundation.h>\n@interface Zlast : NSObject\n- (void)f;\n@end\n",
  );
  await expect(readDeclarations([missing, after])).rejects.toThrow("NotThere.h");
});

test("the blocks that methods take and give, by class, selector and parameter", () => {
  const made = { framework: "F", optional: false };
  expect(
    blockTypes([
      { owner: "A", selector: "-a:b:", types: ["v", { object: "id" }, { block: ["v"] }], ...made },
      { owner: "A", selector: "-c:", types: [{ block: ["v"] }, { object: "id" }], ...made },
      { owner: "B", selector: "+d:", types: ["v", { block: ["B", { object: "C" }] }], ...made },
    ]),
  ).toEqual({
    A: { "-a:b:": { 1: "v@?" }, "-c:": { [RESULT]: "v@?" } },
    B: { "+d:": { 0: "B@?@" } },
  });
});

test("the SDK's", async () => {
  const { methods: found, classes } = await sdkDeclarations();
  const has = (owner: string, selector: string): boolean =>
    found.some((d) => d.owner === owner && d.selector === selector);
  expect(found.length).toBeGreaterThan(80_000);
  expect(has("NSArray", "-enumerateObjectsUsingBlock:")).toBe(true);
  expect(has("NSArray", "+enumerateObjectsUsingBlock:")).toBe(false);
  expect(has("NSArray", "+arrayWithObjects:count:")).toBe(true);
  expect(has("CBCentralManager", "-scanForPeripheralsWithServices:options:")).toBe(true);
  expect(classes.get("NSMutableDictionary")).toMatchObject({
    superclass: "NSDictionary",
    parameters: ["KeyType", "ObjectType"],
    inherits: ["KeyType", "ObjectType"],
  });
  // Only a category Apple does not publish has it.
  expect(found.some((d) => d.selector === "-nsis_descriptionOfVariable:")).toBe(false);
}, 60_000);
