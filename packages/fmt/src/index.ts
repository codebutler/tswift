#!/usr/bin/env bun
/**
 * Bun's formatter, with a line for each call of a chain:
 *
 *   Text(name)
 *     .font(Font.title)
 *     .bold()
 *
 *   bun fmt [--check] [files or folders]
 *
 * `bun fmt` runs this, as it is the `fmt` script in package.json. By itself the
 * formatter puts a chain on one line if it fits, and has no option for that. It
 * does break one that has a comment in it, and everything around it to match. So
 * each call gets a comment, which is taken out afterwards.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";

const ROOT = join(import.meta.dir, "../../..");
const MARK = "//~";

type Link =
  | ts.CallExpression
  | ts.PropertyAccessExpression
  | ts.ElementAccessExpression
  | ts.NonNullExpression;

const isLink = (node: ts.Node): node is Link =>
  ts.isCallExpression(node) ||
  ts.isPropertyAccessExpression(node) ||
  ts.isElementAccessExpression(node) ||
  ts.isNonNullExpression(node);

/** Where the lines of a chain begin: at what follows a call and leads to another. */
function breaks(end: Link): number[] {
  const links: ts.Node[] = [];
  let start: ts.Node = end;
  for (; isLink(start); start = start.expression) links.unshift(start);
  let methods = 0;
  let called = ts.isNewExpression(start);
  // The first property since the last call, which the next call's line begins with.
  let first: ts.PropertyAccessExpression | undefined;
  let previous: ts.Node = start;
  const found: number[] = [];
  for (const link of links) {
    if (ts.isPropertyAccessExpression(link)) {
      if (called) first ??= link;
    } else if (ts.isCallExpression(link)) {
      if (ts.isPropertyAccessExpression(previous)) {
        methods++;
        if (first)
          found.push(
            first
              .getChildren()
              .find(
                (child) =>
                  child.kind === ts.SyntaxKind.DotToken ||
                  child.kind === ts.SyntaxKind.QuestionDotToken,
              )!
              .getStart(),
          );
      }
      called = true;
      first = undefined;
    }
    previous = link;
  }
  return methods > 1 ? found : [];
}

const isMark = (line: string): boolean => line.trim() === MARK;
const marks = (text: string): number => text.split(MARK).length;

function marked(path: string, text: string): string {
  if (
    text
      .split("\n")
      .some(isMark)
  )
    throw new Error(`${path} has a line ${MARK}, which is for the formatter`);
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const at: number[] = [];
  const visit = (node: ts.Node): void => {
    // The formatter leaves what is in a string on its line.
    if (ts.isTemplateExpression(node)) return;
    if (isLink(node) && !(isLink(node.parent) && node.parent.expression === node))
      at.push(...breaks(node));
    ts.forEachChild(node, visit);
  };
  visit(source);
  // An empty line would stay.
  const begun = (i: number): boolean =>
    text
      .slice(text.lastIndexOf("\n", i - 1) + 1, i)
      .trim() === "";
  return (
    at
      .sort((a, b) => b - a)
      .reduce((all, i) => `${all.slice(0, i)}${begun(i) ? "" : "\n"}${MARK}\n${all.slice(i)}`, text)
  );
}

function unmarked(path: string, text: string, before: string): string {
  const lines = text
    .split("\n")
    .filter((line) => !isMark(line))
    .join("\n");
  if (marks(lines) !== marks(before)) throw new Error(`the formatter moved a mark in ${path}`);
  return lines;
}

async function bunFmt(...args: string[]): Promise<string> {
  const run = Bun.spawn([process.execPath, "fmt", "--no-script", ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  if (code !== 0) throw new Error(`bun fmt failed:\n${err}${out}`);
  return out;
}

/** The files, by their path from the top folder, as they should be. */
export async function format(files: ReadonlyMap<string, string>): Promise<Map<string, string>> {
  // The formatter goes by the settings of the folders around it. In the one for
  // temporary files any program can have left some: an `.oxfmtrc.json` there
  // makes it lay out types differently.
  const modules = join(ROOT, "node_modules");
  mkdirSync(modules, { recursive: true });
  const work = mkdtempSync(join(modules, ".fmt-"));
  try {
    writeFileSync(join(work, "bunfig.toml"), readFileSync(join(ROOT, "bunfig.toml")));
    // What git ignores is looked up only as far as this, and `node_modules` is.
    mkdirSync(join(work, ".git"));
    for (const [path, text] of files) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), path.endsWith(".ts") ? marked(path, text) : text);
    }
    await bunFmt("--cwd", work);
    return new Map(
      [...files].map(([path, text]) => [
        path,
        unmarked(path, readFileSync(join(work, path), "utf8"), text),
      ]),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { check: { type: "boolean", short: "c" } },
  });
  const listed = (await bunFmt("--list-files", ...positionals.map((path) => resolve(path))))
    .split("\n")
    .filter(Boolean);
  const files = new Map(
    listed.map((path) => [
      relative(ROOT, resolve(ROOT, path)),
      readFileSync(resolve(ROOT, path), "utf8"),
    ]),
  );
  const changed = [...(await format(files))].filter(([path, text]) => files.get(path) !== text);
  for (const [path, text] of changed) {
    console.log(path);
    if (!values.check) writeFileSync(join(ROOT, path), text);
  }
  if (!values.check) console.log(`formatted ${changed.length} of ${files.size} files`);
  else if (changed.length === 0) console.log(`${files.size} files are formatted`);
  else {
    console.error(`${changed.length} of ${files.size} files are not formatted: run bun fmt`);
    process.exit(1);
  }
}
