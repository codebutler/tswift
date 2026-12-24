/** What an Objective-C class has, from what headers declare of it and of what
 *  it inherits and conforms to. */
import { describe, expect, test } from "bun:test";
import { Api, type LoadedClass } from "tswift/internal/objc/api";
import type {
  ClassDeclaration,
  Declaration,
  Declarations,
  HeaderType,
  Property,
} from "tswift/internal/objc/declarations";

const cls = (
  superclass: string | null,
  more: Partial<ClassDeclaration> = {},
): ClassDeclaration => ({
  superclass,
  inherits: [],
  parameters: [],
  protocols: [],
  framework: "F",
  ...more,
});
const method = (owner: string, selector: string, ...types: HeaderType[]): Declaration => ({
  owner,
  selector,
  types,
  optional: false,
  framework: "F",
});
const object = (name: string, nullable?: boolean): HeaderType => ({
  object: name,
  ...(nullable === undefined ? {} : { nullable }),
});
const property = (owner: string, getter: string, setter: string | null = null): Property => ({
  owner,
  getter,
  setter,
});

function api(
  classes: Record<string, ClassDeclaration>,
  methods: Declaration[],
  properties: Property[] = [],
  protocols: Record<string, readonly string[]> = {},
  extra: LoadedClass[] = [],
): Api {
  const declared: Declarations = {
    classes: new Map(Object.entries(classes)),
    methods,
    properties,
    protocols: new Map(
      Object.entries(protocols)
        .map(([name, refines]) => [name, { protocols: refines, framework: "F" }]),
    ),
    passedOn: new Map(),
  };
  const loaded = new Map(
    Object.entries(classes)
      .map(([name, c]): [string, LoadedClass] => [
        name,
        {
          name,
          superclass: c.superclass,
          framework: "F",
          methods: methods
            .filter((m) => m.owner === name)
            .map((m) => [m.selector, "@16@0:8"]),
          protocols: [],
        },
      ]),
  );
  for (const c of extra) loaded.set(c.name, c);
  return new Api(declared, loaded);
}

describe("the result of a method", () => {
  test("is what the class declares, or a superclass, or a protocol it conforms to", () => {
    const a = api(
      { Root: cls(null), Base: cls("Root", { protocols: ["Named"] }), Leaf: cls("Base") },
      [
        method("Root", "-id", object("Root", false)),
        method("Named", "-name", object("Base", true)),
        method("Leaf", "-own", object("Leaf", false)),
      ],
      [],
      { Named: [] },
    );
    expect(a.result("Leaf", "-own")).toEqual({ object: "Leaf", nullable: false });
    expect(a.result("Leaf", "-id")).toEqual({ object: "Root", nullable: false });
    expect(a.result("Leaf", "-name")).toEqual({ object: "Base", nullable: true });
  });

  test("is any object where only an unrelated class declares it", () => {
    const a = api({ Root: cls(null), Other: cls("Root") }, [
      method("Other", "-title", object("Other", false)),
    ]);
    expect(a.result("Root", "-title")).toEqual({ object: "id", nullable: true });
  });

  test("can be nil unless the header says not, but for one of the receiver's own class", () => {
    const a = api({ Root: cls(null) }, [
      method("Root", "-a", object("Root")),
      method("Root", "-init", object("instancetype")),
      method("Root", "-b", object("instancetype", true)),
    ]);
    expect(a.result("Root", "-a")).toEqual({ object: "Root", nullable: true });
    expect(a.result("Root", "-init")).toEqual({ object: "instancetype", nullable: false });
    expect(a.result("Root", "-b")).toEqual({ object: "instancetype", nullable: true });
  });

  test("of a class that inherits from a generic one says what that is given", () => {
    const a = api(
      {
        Root: cls(null),
        List: cls("Root", { parameters: ["Item"] }),
        Names: cls("List", { inherits: ["Root"] }),
        Pairs: cls("List", { inherits: ["Value"], parameters: ["Key", "Value"] }),
      },
      [
        method("List", "-first", { parameter: "Item", nullable: true }),
        method("List", "-all", { object: "List", args: [{ parameter: "Item" }], nullable: false }),
      ],
    );
    expect(a.result("List", "-first")).toEqual({ parameter: "Item", nullable: true });
    expect(a.result("Names", "-first")).toEqual({ object: "Root", nullable: true });
    expect(a.result("Pairs", "-all")).toEqual({
      object: "List",
      args: [{ parameter: "Value" }],
      nullable: false,
    });
  });
});

describe("the argument of a method", () => {
  const classes = { Root: cls(null), View: cls("Root"), Button: cls("View"), Color: cls("Root") };
  const takes = (types: Record<string, HeaderType>, selector = "-set:"): Api =>
    api(
      classes,
      Object.entries(types)
        .map(([owner, type]) => method(owner, selector, "v", type)),
    );

  test("is what the nearest declaration says, and any object where none does", () => {
    const a = takes({ View: object("Color", false) });
    expect(a.argument("Button", "-set:", 0)).toEqual({ object: "Color", nullable: false });
    expect(a.argument("Color", "-set:", 0)).toBeNull();
  });

  test("of an override can be a subclass or a superclass, and is the superclass's if it is neither", () => {
    expect(
      takes({ View: object("View", false), Button: object("Button", false) }).argument(
        "Button",
        "-set:",
        0,
      ),
    ).toEqual({ object: "Button", nullable: false });
    expect(
      takes({ View: object("Button", false), Button: object("View", false) }).argument(
        "Button",
        "-set:",
        0,
      ),
    ).toEqual({ object: "View", nullable: false });
    expect(
      takes({ View: object("View", false), Button: object("Color", false) }).argument(
        "Button",
        "-set:",
        0,
      ),
    ).toEqual({ object: "View", nullable: false });
  });

  // TypeScript takes one for the other only if one has all that the other has.
  test("of an override can be nil if either can", () => {
    expect(
      takes({ View: object("Button", true), Button: object("View", false) }).argument(
        "Button",
        "-set:",
        0,
      ),
    ).toEqual({ object: "View", nullable: true });
    expect(
      takes({ View: object("View", false), Button: object("Button", true) }).argument(
        "Button",
        "-set:",
        0,
      ),
    ).toEqual({ object: "View", nullable: true });
  });
});

describe("what can be used as something else", () => {
  test("is an object of a class that conforms, itself or by what it inherits from", () => {
    const a = api(
      { Root: cls(null), Text: cls("Root", { protocols: ["Copying"] }), Name: cls("Text") },
      [],
      [],
      { Copying: ["Any"], Any: [], Other: [] },
    );
    const conforming = (protocol: string): HeaderType => ({ object: "id", protocols: [protocol] });
    expect(["Copying", "Any", "Other"].map((p) => a.fits(object("Name"), conforming(p)))).toEqual([
      true,
      true,
      false,
    ]);
    expect([
      a.fits(object("Name"), object("Text")),
      a.fits(object("Text"), object("Name")),
      a.fits(object("Name"), object("id")),
    ]).toEqual([true, false, true]);
  });
});

test("what a class has from one that no header declares is not inherited: the types of that are nowhere", () => {
  const hidden: LoadedClass = {
    name: "Hidden",
    superclass: "Root",
    framework: "F",
    methods: [["-queue", "@16@0:8"]],
    protocols: [],
  };
  const a = api(
    { Root: cls(null), State: cls("Hidden"), Input: cls("State", { protocols: ["Queued"] }) },
    [{ ...method("Queued", "-queue", object("Root")), encoding: "@16@0:8" }],
    [],
    { Queued: [] },
    [hidden],
  );
  expect(a.encoding("State", "-queue")).toBeNull();
  expect(a.isInherited("Input", "State", "-queue")).toBe(false);
  // One in no header either has its methods in its own file.
  expect(a.encoding("Hidden", "-queue")).toBe("@16@0:8");
});

describe("a protocol that a class conforms to", () => {
  test("only by what another framework says, is not what the class itself declares", () => {
    const a = api(
      { Root: cls(null, { protocols: ["Named", "Drawn"], adopted: { Drawn: "G" } }) },
      [
        method("Named", "-name", object("Root")),
        method("Named", "-both", "v"),
        method("Drawn", "-draw", "v"),
        method("Drawn", "-both", "v"),
      ].map((m) => ({ ...m, encoding: "v16@0:8" })),
      [],
      { Named: [], Drawn: [] },
    );
    expect([...a.declaredBy("Root")]).toEqual(["-name", "-both"]);
    expect(a.adopted("Root", "G")).toEqual(["-draw"]);
    expect(a.adopted("Root", "F")).toEqual([]);
  });

  test("is unlike the class if one has as a method what the other has as a property, or the runtime has not all of it", () => {
    const of = (protocol: string, selector: string, optional = false): Declaration => ({
      ...method(protocol, selector, "q"),
      encoding: "q16@0:8",
      optional,
    });
    const a = api(
      {
        Root: cls(null),
        Tile: cls("Root", { protocols: ["Sized", "Late", "Fine"] }),
        Small: cls("Tile", { protocols: ["Sized"] }),
      },
      [
        method("Tile", "-size", "q"),
        of("Sized", "-size"),
        of("Late", "-later"),
        of("Fine", "-maybe", true),
      ],
      [property("Tile", "-size")],
      { Sized: [], Late: [], Fine: [] },
    );
    expect(["Sized", "Late", "Fine"].map((p) => a.unlike(p))).toEqual([["Tile"], ["Tile"], []]);
  });
});

describe("a class that no header declares", () => {
  // Core Image's `CIImageProcessorInOut` has `-surface`, and a subclass is
  // what the headers call a `CIImageProcessorInput`, with a property.
  test("does not say of a method what a header contradicts of a subclass", () => {
    const hidden = (name: string, superclass: string, protocols: string[] = []): LoadedClass => ({
      name,
      superclass,
      framework: "F",
      methods: [
        ["-surface", "@16@0:8"],
        ["-other", "@16@0:8"],
      ],
      protocols,
    });
    const a = api(
      { Root: cls(null) },
      [method("Input", "-surface", object("Root"))],
      [property("Input", "-surface")],
      { Input: [] },
      [hidden("InOut", "Root"), hidden("In", "InOut", ["Input"])],
    );
    expect([
      a.isUnclear("InOut", "-surface"),
      a.isUnclear("InOut", "-other"),
      a.isUnclear("In", "-surface"),
    ]).toEqual([true, false, false]);
  });
});

describe("a method that overrides another", () => {
  const classes = { Root: cls(null), View: cls("Root"), Cell: cls("View"), Label: cls("View") };

  test("has the superclass's type where its own does not fit it", () => {
    const a = api(classes, [
      method("View", "-cell", object("Cell", false)),
      method("Label", "-cell", object("id", false)),
      method("Cell", "-cell", object("Root", false)),
    ]);
    expect(a.result("Label", "-cell")).toEqual({ object: "Cell", nullable: false });
    expect(a.result("Cell", "-cell")).toEqual({ object: "Cell", nullable: false });
  });

  test("keeps its own where that is a subclass", () => {
    const a = api(classes, [
      method("Root", "-view", object("View", false)),
      method("View", "-view", object("Label", false)),
    ]);
    expect(a.result("View", "-view")).toEqual({ object: "Label", nullable: false });
  });

  test("makes the superclass's say that it can be nil, if it can", () => {
    const a = api(classes, [
      method("Root", "-view", object("View", false)),
      method("Label", "-view", object("View", true)),
    ]);
    expect(a.result("Root", "-view")).toEqual({ object: "View", nullable: true });
    expect(a.result("View", "-view")).toEqual({ object: "View", nullable: true });
  });
});

test("an initializer that can give nil does not make that of all classes one that can", () => {
  const a = api({ Root: cls(null), View: cls("Root"), Cell: cls("View"), Old: cls("Root") }, [
    method("Root", "-init", object("instancetype")),
    method("Old", "-init", object("id")),
    method("Cell", "-init", object("instancetype", true)),
    method("View", "-initWithName:", object("instancetype", false), "@"),
    method("Cell", "-initWithName:", object("instancetype", true), "@"),
  ]);
  expect(a.result("Root", "-init").nullable).toBe(false);
  expect(a.result("Cell", "-init").nullable).toBe(false);
  expect(a.result("View", "-initWithName:").nullable).toBe(true);
});

describe("a property", () => {
  test("is one for subclasses, which can also make it one that can be set", () => {
    const a = api(
      { Root: cls(null), Leaf: cls("Root") },
      [method("Root", "-title", object("Root"))],
      [property("Root", "-title"), property("Leaf", "-title", "setTitle:")],
    );
    expect(a.property("Root", "-title")).toEqual({ setter: null });
    expect(a.property("Leaf", "-title")).toEqual({ setter: "setTitle:" });
  });

  test("is not what a class of another line calls one", () => {
    const a = api(
      { Root: cls(null), A: cls("Root"), B: cls("Root") },
      [method("A", "-title", object("Root")), method("B", "-title", object("Root"))],
      [property("A", "-title")],
    );
    expect(a.property("B", "-title")).toBeNull();
  });

  test("or a method is what the superclass says, where a class says otherwise", () => {
    const methods = [
      method("Root", "-a", "B"),
      method("Leaf", "-a", "B"),
      method("Root", "-b", "B"),
      method("Leaf", "-b", "B"),
    ];
    const a = api({ Root: cls(null), Leaf: cls("Root") }, methods, [
      property("Root", "-a"),
      property("Leaf", "-b"),
    ]);
    expect(a.property("Leaf", "-a")).toEqual({ setter: null });
    expect(a.property("Leaf", "-b")).toBeNull();
  });

  test("of a protocol is one of the classes that conform", () => {
    const a = api(
      { Root: cls(null, { protocols: ["Named"] }), Leaf: cls("Root") },
      [method("Named", "-name", object("Root"))],
      [property("Named", "-name", "setName:")],
      { Named: [], Other: ["Named"] },
    );
    expect(a.property("Leaf", "-name")).toEqual({ setter: "setName:" });
    expect(a.property("Other", "-name")).toEqual({ setter: "setName:" });
  });

  test("is what its setter sets, wherever that is declared", () => {
    const a = api(
      { Root: cls(null), Leaf: cls("Root") },
      [
        method("Root", "-title", "B"),
        method("Leaf", "-setTitle:", "v", "B"),
        method("Root", "-setSize:", "v", "B"),
      ],
      [property("Root", "-title"), property("Leaf", "-title", "setTitle:")],
    );
    expect(a.setterOf("Leaf", "-setTitle:")).toBe("-title");
    expect(a.setterOf("Leaf", "+setTitle:")).toBeNull();
    expect(a.setterOf("Root", "-setTitle:")).toBeNull();
    expect(a.setterOf("Root", "-setSize:")).toBeNull();
  });

  test("of a class that no header declares comes from the protocols the runtime says it has", () => {
    const hidden: LoadedClass = {
      name: "Hidden",
      superclass: "Root",
      framework: "F",
      methods: [["-name", "@16@0:8"]],
      protocols: ["Named"],
    };
    const a = api(
      { Root: cls(null) },
      [method("Named", "-name", object("Root", false))],
      [property("Named", "-name")],
      { Named: [] },
      [hidden],
    );
    expect(a.property("Hidden", "-name")).toEqual({ setter: null });
    expect(a.result("Hidden", "-name")).toEqual({ object: "Root", nullable: false });
  });

  test("the table a program reads has them, and the methods another class has as properties", () => {
    const a = api(
      { Root: cls(null, { protocols: ["Named"] }), Leaf: cls("Root") },
      [
        method("Leaf", "-name", "B"),
        method("Leaf", "-other", "B"),
        method("Root", "-open", "B"),
        method("Root", "-size", "B"),
      ],
      [
        property("Named", "-name", "setName:"),
        property("Root", "-open", "putOpen:"),
        property("Root", "-size"),
      ],
      { Named: [] },
    );
    expect(a.table()).toEqual({
      classes: {
        Root: { conforms: ["Named"], members: { "-open": "putOpen:", "-size": null } },
        Leaf: { members: { "-name": false } },
      },
      protocols: { Named: { members: { "-name": true } } },
    });
  });
});
