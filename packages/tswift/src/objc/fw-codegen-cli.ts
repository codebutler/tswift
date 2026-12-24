#!/usr/bin/env bun
/**
 * Writes the wrappers of Objective-C classes and protocols:
 *
 *   bun run src/objc/fw-codegen-cli.ts CoreLocation
 *   bun run src/objc/fw-codegen-cli.ts --all
 *
 *   generated/objc/<Framework>/   a file for each class and protocol
 *   generated/objc/<Framework>.ts all of them
 *   generated/objc/_blocks.ts     the signatures of the blocks methods take and give
 *   generated/objc/_members.ts    what is a property, for the runtime
 *   generated/objc/_methods.ts    what a class written in TypeScript can override
 *
 * The SDK's headers are read once, here. What the runtime has of a framework
 * is asked in a process of its own (`introspect.ts`), as many at a time as
 * leaves two processors free: a crash then costs one framework, and what the
 * runtime lists does not depend on which others are loaded. The files are
 * written here, as the types of one framework name classes of others.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { Api, type LoadedClass } from "./api";
import { categoryTypes, classFile, HEADER, Places, RUNTIME } from "./class-file";
import { blockTypes, sdkDeclarations, type Declarations } from "./declarations";
import { resolveFrameworkBinaryPath } from "./fw-discovery";
import { describeFramework, type FrameworkDescription, type Own, type Wanted } from "./introspect";
import { identifier } from "./names";
import { protocolFile } from "./protocol-file";

function listSystemFrameworks(): string[] {
  const root = "/System/Library/Frameworks";
  const out: string[] = [];
  try {
    for (const entry of readdirSync(root)) {
      if (!entry.endsWith(".framework")) continue;
      const name = entry.replace(/\.framework$/, "");
      const fullPath = `${root}/${entry}`;
      try {
        const st = statSync(fullPath);
        if (!st.isDirectory()) continue;
      } catch {
        continue;
      }
      out.push(name);
    }
  } catch {
    /* ignore */
  }
  // Pseudo-framework: NSObject / NSProxy live in libobjc.A.dylib, not
  // any .framework. See fw-discovery.ts NON_FRAMEWORK_IMAGES.
  out.push("ObjCRuntime");
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

export interface SweepResult {
  readonly framework: string;
  readonly status: "ok" | "empty" | "error";
  readonly classes?: number;
  readonly protocols?: number;
  readonly files?: number;
  /** Classes in its headers that the runtime does not have, with it loaded. */
  readonly missing?: readonly string[];
  readonly error?: string;
  readonly durationMs: number;
}

/** What a framework's own headers declare. */
function ownOf(framework: string, { classes, protocols, methods }: Declarations, api: Api): Own {
  const of = (all: ReadonlyMap<string, { readonly framework: string | null }>): string[] =>
    [...all]
      .filter(([, declared]) => (declared.framework ?? RUNTIME) === framework)
      .map(([name]) => name);
  const categories: Record<string, string[]> = {};
  const added = new Map<string, Set<string>>();
  for (const { owner, selector, framework: by } of methods) {
    const home = classes.get(owner);
    if (home === undefined || home.framework === by) continue;
    added.set(owner, (added.get(owner) ?? new Set()).add(selector));
    if ((by ?? RUNTIME) === framework) (categories[owner] ??= []).push(selector);
  }
  for (const [owner, { adopted = {} }] of classes) {
    for (const by of new Set(Object.values(adopted))) {
      const selectors = api
        .adopted(owner, by)
        .filter(
          (selector) =>
            !added
              .get(owner)
              ?.has(selector),
        );
      for (const selector of selectors)
        added.set(owner, (added.get(owner) ?? new Set()).add(selector));
      if ((by ?? RUNTIME) === framework && selectors.length > 0)
        categories[owner] = [...(categories[owner] ?? []), ...selectors];
    }
  }
  const members = (names: Iterable<string>): Record<string, readonly string[]> =>
    Object.fromEntries(
      [...names].map((name) => [
        name,
        [...api.declaredBy(name)].filter(
          (selector) =>
            !added
              .get(name)
              ?.has(selector),
        ),
      ]),
    );
  const own = new Set(of(classes));
  // Any class in the library can inherit from one of these.
  const above = new Set(
    [...own, "NSObject"]
      .flatMap((name) => api.lineage(name))
      .filter((name) => !own.has(name)),
  );
  return { classes: members(own), categories, inherited: members(above), protocols: of(protocols) };
}

type Described =
  | { readonly description: FrameworkDescription; readonly durationMs: number }
  | { readonly error: string; readonly durationMs: number };

async function describeAlone(
  framework: string,
  wanted: string,
  own: string,
  out: string,
): Promise<Described> {
  const start = Date.now();
  const run = Bun.spawn(
    [process.execPath, import.meta.path, framework, "--describe", wanted, own, out],
    { stdout: "ignore", stderr: "pipe", timeout: 90_000 },
  );
  const [stderr, exit] = await Promise.all([new Response(run.stderr).text(), run.exited]);
  const durationMs = Date.now() - start;
  if (exit !== 0)
    return {
      error: stderr.trim() || `exit ${exit}${run.signalCode ? `, ${run.signalCode}` : ""}`,
      durationMs,
    };
  return { description: JSON.parse(readFileSync(out, "utf8")) as FrameworkDescription, durationMs };
}

/** All of a framework, in one file: `AppKit.ts`, beside the folder. */
const INDEX = "index";

/** The files of one framework, by name. */
function filesFor(
  framework: string,
  { classes, protocols, categories }: FrameworkDescription,
  api: Api,
  places: Places,
): Map<string, string> {
  const files = new Map<string, string>();
  const frameworkPath = resolveFrameworkBinaryPath(framework);
  const index: string[] = [];
  const taken = new Set<string>();
  const add = (path: string, text: string, exported: string): void => {
    // Most disks do not tell `a` from `A`.
    if (taken.has(path.toLowerCase())) throw new Error(`${framework} has two of ${path}`);
    taken.add(path.toLowerCase());
    files.set(path, text);
    index.push(`export ${exported} from "./${framework}/${path.slice(0, -".ts".length)}";`);
  };
  for (const { name } of classes) {
    const cls = api.loaded.get(name)!;
    if (cls.framework !== framework) continue;
    const id = identifier(name);
    add(`${places.classFile(name)}.ts`, classFile(api, places, cls), `{ ${id}, type ${id}Static }`);
  }
  const made = new Map(protocols.map((spec) => [spec.name, spec]));
  const declared = [...api.declared.protocols]
    .filter(([, p]) => (p.framework ?? RUNTIME) === framework)
    .map(([name]) => name);
  for (const name of [...new Set([...declared, ...made.keys()])].sort()) {
    const id = identifier(name);
    const file = protocolFile(
      api,
      places,
      framework,
      frameworkPath ?? "",
      name,
      made.get(name) ?? null,
    );
    if (file === null) continue;
    add(`protocols/${id}.ts`, file.text, `{ ${file.exports.join(", ")} }`);
  }
  for (const name of api.declared.passedOn.get(framework) ?? []) {
    const from = places.class(name);
    if (from !== null)
      add(
        `${places.classFile(name)}.ts`,
        `${HEADER}\nexport * from "../${from}/${places.classFile(name)}";\n`,
        "*",
      );
    const protocol = places.protocol(name);
    if (protocol !== null)
      add(
        `protocols/${identifier(name)}.ts`,
        `${HEADER}\nexport * from "../../${protocol}/protocols/${identifier(name)}";\n`,
        "*",
      );
  }
  files.set(INDEX, [HEADER, ...index, ""].join("\n"));
  files.set(
    "_runtime.ts",
    [
      HEADER,
      ...categoryTypes(api, places, framework, categories),
      `import { wrapObjCClass } from "../../../src/objc/runtime";`,
      `export function w<T>(name: string): T { return wrapObjCClass<T>(name, ${JSON.stringify(frameworkPath)}); }`,
      "",
    ].join("\n"),
  );
  return files;
}

const asModule = (name: string, what: string, value: object): string =>
  [
    HEADER,
    `/** ${what}, as JSON. */`,
    `export const ${name} = ${JSON.stringify(JSON.stringify(value))};`,
    "",
  ].join("\n");

/** Make the wrappers of `frameworks`. The results are in the same order. */
export async function sweep(
  frameworks: readonly string[],
  outRoot: string,
  onDone?: (result: SweepResult, done: number) => void,
): Promise<SweepResult[]> {
  const dir = mkdtempSync(join(tmpdir(), "objc-sweep-"));
  try {
    const declared = await sdkDeclarations();
    const wanted = join(dir, "wanted.json");
    writeFileSync(
      wanted,
      JSON.stringify({
        selectors: [...new Set(declared.methods.map((m) => m.selector))],
        classes: [...declared.classes.keys()],
        protocols: [...declared.protocols.keys()],
      } satisfies Wanted),
    );
    const headers = new Api(declared, new Map());
    const described: Described[] = [];
    let next = 0;
    const work = async (): Promise<void> => {
      while (next < frameworks.length) {
        const at = next++;
        const own = join(dir, `${at}-own.json`);
        writeFileSync(own, JSON.stringify(ownOf(frameworks[at]!, declared, headers)));
        described[at] = await describeAlone(frameworks[at]!, wanted, own, join(dir, `${at}.json`));
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, work));

    // A class is described by its own framework's process, and by those of
    // frameworks that inherit from it.
    const loaded = new Map<string, LoadedClass>();
    for (const d of described) {
      if ("error" in d) continue;
      for (const cls of d.description.classes)
        if (
          !loaded.has(cls.name) ||
          (cls.framework !== null && loaded.get(cls.name)!.framework === null)
        )
          loaded.set(cls.name, cls);
    }
    for (const d of described) {
      if ("error" in d) continue;
      for (const [name, methods] of Object.entries(d.description.categories)) {
        const cls = loaded.get(name);
        if (cls) loaded.set(name, { ...cls, added: [...(cls.added ?? []), ...methods] });
      }
    }
    const api = new Api(declared, loaded);
    const places = new Places(api, new Set(frameworks), new Set(listSystemFrameworks()));
    mkdirSync(outRoot, { recursive: true });
    writeFileSync(
      join(outRoot, "_blocks.ts"),
      asModule("blocks", "`BlockTypes` of `objc/declarations.ts`", blockTypes(declared.methods)),
    );
    writeFileSync(
      join(outRoot, "_members.ts"),
      asModule("members", "`MemberTable` of `objc/api.ts`", api.table()),
    );
    writeFileSync(
      join(outRoot, "_methods.ts"),
      asModule("methods", "`MethodTable` of `objc/api.ts`", api.methodTable()),
    );
    return frameworks.map((framework, at): SweepResult => {
      const d = described[at]!;
      const { durationMs } = d;
      const report = (result: SweepResult): SweepResult => {
        onDone?.(result, at + 1);
        return result;
      };
      if ("error" in d) return report({ framework, status: "error", error: d.error, durationMs });
      const files = filesFor(framework, d.description, api, places);
      const out = join(outRoot, framework);
      if (existsSync(out)) rmSync(out, { recursive: true, force: true });
      mkdirSync(join(out, "protocols"), { recursive: true });
      for (const [name, text] of files)
        writeFileSync(name === INDEX ? `${out}.ts` : join(out, name), text);
      const protocols = [...files.keys()].filter((name) => name.startsWith("protocols/")).length;
      const classes = files.size - protocols - 2;
      return report({
        framework,
        status: classes === 0 && protocols === 0 ? "empty" : "ok",
        classes,
        protocols,
        files: files.size,
        missing: d.description.missing,
        durationMs,
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runAll(outRoot: string): Promise<void> {
  const frameworks = listSystemFrameworks();
  console.log(`Discovered ${frameworks.length} frameworks under /System/Library/Frameworks`);

  const results = await sweep(frameworks, outRoot, (r, done) => {
    const what =
      r.status === "ok"
        ? `OK ${r.classes}c/${r.protocols}p`
        : r.status === "empty"
          ? "empty"
          : `ERROR ${r.error}`;
    console.log(`[${done}/${frameworks.length}] ${r.framework} ... ${what} (${r.durationMs}ms)`);
  });

  const totalClasses = results.reduce((s, r) => s + (r.classes ?? 0), 0);
  const totalProtos = results.reduce((s, r) => s + (r.protocols ?? 0), 0);
  const totalFiles = results.reduce((s, r) => s + (r.files ?? 0), 0);
  const okCount = results.filter((r) => r.status === "ok").length;
  const emptyCount = results.filter((r) => r.status === "empty").length;
  const errCount = results.filter((r) => r.status === "error").length;

  console.log("");
  console.log("─── Sweep summary ────────────────────────────────");
  console.log(`Frameworks total : ${frameworks.length}`);
  console.log(`  OK             : ${okCount}`);
  console.log(`  empty          : ${emptyCount}`);
  console.log(`  ERROR          : ${errCount}`);
  console.log(`Classes emitted  : ${totalClasses}`);
  console.log(`Protocols emit   : ${totalProtos}`);
  console.log(`Files emitted    : ${totalFiles}`);
  const missing = results.filter((r) => (r.missing ?? []).length > 0);
  console.log(`In headers only  : ${missing.reduce((s, r) => s + r.missing!.length, 0)}`);
  for (const r of missing) console.log(`  ${r.framework}: ${r.missing!.join(", ")}`);
  console.log("");

  if (errCount > 0)
    throw new Error(
      `${errCount} frameworks failed: ${results
        .filter((r) => r.status === "error")
        .map((r) => r.framework)
        .join(", ")}`,
    );
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [frameworkName] = args;
  if (frameworkName === undefined) {
    console.error("Usage: bun run src/objc/fw-codegen-cli.ts <FrameworkName> | --all");
    process.exit(1);
  }
  const outRoot = option(args, "--out-root") ?? "generated/objc";
  if (frameworkName === "--all") {
    await runAll(outRoot);
    return;
  }
  const at = args.indexOf("--describe");
  if (at < 0) {
    const [made] = await sweep([frameworkName], outRoot);
    if (made!.status === "error") throw new Error(made!.error);
    console.log(
      `Generated ${made!.files} files (${made!.classes} classes, ${made!.protocols} protocols) in ${outRoot}/${frameworkName}/`,
    );
    return;
  }
  const [wanted, own, to] = args.slice(at + 1) as [string, string, string];
  const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(
    to,
    JSON.stringify(describeFramework(frameworkName, read(wanted) as Wanted, read(own) as Own)),
  );
}

if (import.meta.main) await main();
