/** The file for a protocol: the type of an object that conforms, and a function
 *  that makes one out of TypeScript functions. */
import type { Api } from "./api";
import {
  answerType,
  FileTypes,
  givenType,
  HEADER,
  isPassable,
  membersOf,
  OBJECT,
  signature,
  type Places,
} from "./class-file";
import { argumentTypes, RESULT, resultType, whyUnpassable, type ObjCSignature } from "./encoding";
import { identifier, selectorToParamNames, selectorToTSName } from "./names";
import { withBlockTypes } from "./block-signature";
import { encodingOf, isBlock } from "./declarations";
import type { ProtocolSpec } from "./protocol-discovery";

/** What an object that conforms to a protocol has. */
function conformingType(api: Api, places: Places, types: FileTypes, protocol: string): string[] {
  const { protocols } = api.declared.protocols.get(protocol)!;
  const encodings = new Map(
    api
      .refined(protocol)
      .toReversed()
      .flatMap((p) =>
        api
          .members(p)
          .map((m) => [m.selector, m.encoding!] as const),
      ),
  );
  const methods = api
    .members(protocol)
    .map(({ selector, encoding, optional }) => ({ selector, encoding: encoding!, optional }));
  const members = membersOf(
    api,
    types,
    protocol,
    "-",
    methods,
    (selector) => encodings.get(selector) ?? null,
  );
  const refined = protocols
    .map((p) => types.protocol(p))
    .filter((p) => p !== null);
  return [
    `export interface ${places.protocolName(protocol)}${refined.length > 0 ? ` extends ${refined.join(", ")}` : ""} {`,
    ...(refined.length > 0 ? [] : ["  readonly _ptr: bigint;"]),
    ...[...members]
      .filter(([member]) => member !== "_ptr")
      .flatMap(([, lines]) => lines.map((line) => `  ${line}`)),
    "}",
    "",
  ];
}

/** Why a method cannot be written in TypeScript, or its types. */
function readMethod(selector: string, encoding: string): ObjCSignature | string {
  const sig = signature(encoding);
  return sig === null ? "a type that has no encoding" : (whyUnpassable(selector, sig) ?? sig);
}

/** `makeX`, for a protocol that the runtime has, and the type of what it takes.
 *  Null if no function could be a method of it. */
function implementation(
  api: Api,
  places: Places,
  types: FileTypes,
  { name, methods }: ProtocolSpec,
  functions: string,
  frameworkPath: string,
): string[] | null {
  // A class method can have the name of an instance method. The function is both.
  const nameOf = (selector: string): string => selectorToTSName(selector);
  const mayLack = new Set(
    methods
      .filter((m) => !m.required)
      .map((m) => nameOf(m.selector)),
  );
  const lines = new Set<string>();
  const table = new Map<string, string[]>();
  for (const { protocol, selector, encoding, isInstance } of methods) {
    const key = `${isInstance ? "-" : "+"}${selector}`;
    const sig = readMethod(selector, encoding);
    if (typeof sig === "string") {
      lines.add(`  // ${key} has ${sig}: ${encoding}`);
      continue;
    }
    const names = selectorToParamNames(selector);
    const blockAt = (at: number): string | null => {
      const header = api.parameter(protocol, key, at);
      return header !== null && isBlock(header) && isPassable(header)
        ? encodingOf(header).slice("@?<".length, -1)
        : null;
    };
    const parameters = argumentTypes(sig).map(
      (type, i) =>
        `${names[i] ?? `arg${i}`}: ${givenType(type, api.parameter(protocol, key, i), types, null)}`,
    );
    const result = answerType(resultType(sig), api.parameter(protocol, key, RESULT), types, null);
    lines.add(
      `  ${nameOf(selector)}${mayLack.has(nameOf(selector)) ? "?" : ""}(${parameters.join(", ")}): ${result};`,
    );
    table.set(nameOf(selector), [
      ...(table.get(nameOf(selector)) ?? []),
      key,
      withBlockTypes(encoding, blockAt),
    ]);
  }
  if (table.size === 0) return null;
  const made = api.declared.protocols.has(name) ? places.protocolName(name) : OBJECT;
  return [
    `export interface ${functions} {`,
    ...lines,
    "}",
    "",
    `/** An object that conforms to ${name}, whose methods are \`functions\`. */`,
    `export function make${identifier(name)}(functions: Partial<${functions}>): ${made} {`,
    `  return implement(${JSON.stringify(name)}, ${JSON.stringify(frameworkPath)}, {`,
    ...[...table].map(([method, selectors]) => `    ${method}: ${JSON.stringify(selectors)},`),
    "  }, functions);",
    "}",
    "",
  ];
}

/** The file of a protocol and what it exports, or null if there is nothing to
 *  write. `spec` is what the runtime has of it, if it does. */
export function protocolFile(
  api: Api,
  places: Places,
  framework: string,
  frameworkPath: string,
  name: string,
  spec: ProtocolSpec | null,
): { readonly text: string; readonly exports: readonly string[] } | null {
  const isDeclared = api.declared.protocols.has(name);
  const types = new FileTypes(
    api,
    places,
    framework,
    "../../",
    isDeclared ? places.protocolName(name) : "",
  );
  const functions = places.implementationName(name);
  const type = isDeclared ? conformingType(api, places, types, name) : [];
  const made =
    spec === null ? null : implementation(api, places, types, spec, functions, frameworkPath);
  if (!isDeclared && made === null) return null;
  return {
    text: [
      HEADER,
      ...types.imports(),
      ...(made === null ? [] : [`import { implement } from "../../../../src/objc/implement";`]),
      "",
      ...type,
      ...(made ?? []),
    ].join("\n"),
    exports: [
      ...(isDeclared ? [`type ${places.protocolName(name)}`] : []),
      ...(made === null ? [] : [`type ${functions}`, `make${identifier(name)}`]),
    ],
  };
}
