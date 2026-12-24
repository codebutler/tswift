#!/usr/bin/env bun
/**
 * What of each framework is public, and how many of its blocks have signatures.
 *
 * For every class the ObjC runtime exposes in a framework's dyld image, sort
 * each installed selector into declared API (a public SDK header declares it)
 * and undeclared (it exists only because some category installed it). Then, for
 * every declared method carrying a block parameter, report which precedence
 * level supplies the block's signature.
 *
 *   bun run scripts/objc-visibility-report.ts [Framework ...]
 *
 * With no arguments it reports the frameworks this project generates most
 * heavily. The numbers are measured, not estimated — nothing here consults a
 * selector's spelling.
 */
import { dlopen, FFIType, toArrayBuffer, type Pointer } from "bun:ffi";
import { sdkDeclarations } from "../src/objc/declarations";
import { parseEncoding } from "../src/objc/encoding";
import { resolveBlockSignature } from "../src/objc/block-signature";
import { discoverFrameworkClasses } from "../src/objc/fw-discovery";

const DEFAULT_FRAMEWORKS = [
  "Foundation",
  "AppKit",
  "CoreData",
  "AVFoundation",
  "MapKit",
  "CoreLocation",
  "UserNotifications",
  "WebKit",
  "Photos",
  "Contacts",
];

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_copyClassNamesForImage: { args: [FFIType.cstring, FFIType.ptr], returns: FFIType.u64 },
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  object_getClass: { args: [FFIType.u64], returns: FFIType.u64 },
  class_copyMethodList: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u64 },
  method_getName: { args: [FFIType.u64], returns: FFIType.u64 },
  method_getTypeEncoding: { args: [FFIType.u64], returns: FFIType.cstring },
  sel_getName: { args: [FFIType.u64], returns: FFIType.cstring },
});
const o = libobjc.symbols;
const cstr = (s: string): Buffer => Buffer.from(`${s}\0`);

interface Tally {
  declared: number;
  undeclared: number;
  blockMethods: number;
  bySource: Record<string, number>;
  unsupported: Record<string, number>;
}

const { methods: declarations } = await sdkDeclarations();
const selectors = new Set(declarations.map((d) => d.selector));
const frameworks = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_FRAMEWORKS;

console.log(
  `SDK declaration index: ${declarations.length} methods across ${new Set(declarations.map((d) => d.framework)).size} frameworks\n`,
);
const header =
  "framework".padEnd(20) +
  "declared".padStart(10) +
  "undeclared".padStart(12) +
  "declared%".padStart(11) +
  "  block params (level 1 / unsupported)";
console.log(header);
console.log("-".repeat(header.length));

const totals: Tally = {
  declared: 0,
  undeclared: 0,
  blockMethods: 0,
  bySource: {},
  unsupported: {},
};

for (const fw of frameworks) {
  const t: Tally = { declared: 0, undeclared: 0, blockMethods: 0, bySource: {}, unsupported: {} };
  for (const cn of discoverFrameworkClasses(fw)) {
    const cls = o.objc_getClass(cstr(cn)) as bigint;
    if (cls === 0n) continue;
    for (const isClass of [false, true]) {
      const target = isClass ? (o.object_getClass(cls) as bigint) : cls;
      const count = new Uint32Array(1);
      const list = o.class_copyMethodList(target, count) as bigint;
      if (list === 0n) continue;
      const ms = new BigUint64Array(toArrayBuffer(Number(list) as Pointer, 0, count[0]! * 8));
      for (let i = 0; i < count[0]!; i++) {
        const m = ms[i]!;
        const selector = o.sel_getName(o.method_getName(m) as bigint) as unknown as string;
        const declared = selectors.has(`${isClass ? "+" : "-"}${selector}`);
        if (declared) t.declared++;
        else {
          t.undeclared++;
          continue;
        }

        const encoding = (o.method_getTypeEncoding(m) as unknown as string | null) ?? "";
        if (!encoding.includes("@?")) continue;
        const { args } = parseEncoding(encoding);
        for (let p = 0; p < args.length; p++) {
          if (args[p] !== "block") continue;
          t.blockMethods++;
          const r = resolveBlockSignature({
            owner: cn,
            selector,
            classMethod: isClass,
            paramIndex: p,
            encoding,
          });
          if (r.kind === "resolved") t.bySource[r.source] = (t.bySource[r.source] ?? 0) + 1;
          else t.unsupported[r.reason] = (t.unsupported[r.reason] ?? 0) + 1;
        }
      }
    }
  }
  const total = t.declared + t.undeclared;
  const pct = total === 0 ? 0 : (100 * t.declared) / total;
  const level1 = t.bySource["sdk-declaration"] ?? 0;
  const unsupported = Object.values(t.unsupported)
    .reduce((a, b) => a + b, 0);
  console.log(
    fw.padEnd(20) +
      String(t.declared).padStart(10) +
      String(t.undeclared).padStart(12) +
      `${pct.toFixed(1)}%`.padStart(11) +
      `  ${t.blockMethods} (${level1} / ${unsupported})`,
  );
  totals.declared += t.declared;
  totals.undeclared += t.undeclared;
  totals.blockMethods += t.blockMethods;
  for (const [k, v] of Object.entries(t.bySource))
    totals.bySource[k] = (totals.bySource[k] ?? 0) + v;
  for (const [k, v] of Object.entries(t.unsupported))
    totals.unsupported[k] = (totals.unsupported[k] ?? 0) + v;
}

const grand = totals.declared + totals.undeclared;
console.log("-".repeat(header.length));
console.log(
  "TOTAL".padEnd(20) +
    String(totals.declared).padStart(10) +
    String(totals.undeclared).padStart(12) +
    `${((100 * totals.declared) / grand).toFixed(1)}%`.padStart(11) +
    `  ${totals.blockMethods}`,
);
console.log("\nBlock parameters by precedence level:");
for (const [k, v] of Object.entries(totals.bySource)) console.log(`  resolved via ${k}: ${v}`);
for (const [k, v] of Object.entries(totals.unsupported)) console.log(`  unsupported (${k}): ${v}`);
