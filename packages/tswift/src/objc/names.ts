/** What generated TypeScript calls selectors, their parameters, classes and
 *  protocols, and the types of what is not an object. */

export function objcToTS(t: string): string {
  switch (t) {
    case "void":
      return "void";
    case "object":
      return "{ readonly _ptr: bigint }";
    case "class":
      return "{ readonly _ptr: bigint }";
    // Selectors are SEL pointers (u64). Callers obtain one via
    // objc.sel("name") or by reading SEL from another method's return.
    case "selector":
      return "bigint";
    case "bool":
      return "boolean";
    case "int8":
    case "uint8":
    case "int16":
    case "uint16":
    case "int32":
    case "uint32":
    case "float":
    case "double":
      return "number";
    case "int64":
    case "uint64":
      return "bigint";
    // `const char *`.
    case "cstring":
      return "string";
    case "pointer":
      return "bigint";
    // Blocks as method return values are opaque pointers to ObjC blocks. The
    // TS type used to be `() => void` which made sense when blocks were ONLY
    // params (caller supplies a JS function we wrap), but for returns the
    // value IS a bigint pointer, as `@?`
    // does not say what the block takes.
    case "block":
      return "bigint";
    // Unrecognized token — should be unreachable since the parser handles
    // every documented ObjC encoding code (see encoding.ts). If new SDKs
    // introduce a type code we miss, this throw ensures we notice at
    // codegen time instead of silently emitting `unknown`.
    default:
      throw new Error(
        `objcToTS: unrecognized type token "${t}" — extend encoding.ts to handle this token`,
      );
  }
}

export function selectorToTSName(sel: string): string {
  // "setDesiredAccuracy:" -> "setDesiredAccuracy"
  // "locationManager:didUpdateLocations:" -> "locationManager_didUpdateLocations"
  return (
    sel
      .replace(/:/g, "_")
      .replace(/_$/, "")
  );
}

// JS reserved words that cannot be used as parameter names. Sourced from
// the ECMAScript Reserved-Words spec (excludes contextual keywords like
// `await`/`yield` which are only reserved in module/strict contexts — but
// since all our generated code is module-level it's safe to forbid them).
const _JS_RESERVED = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "of",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "await",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  // Strict-mode-only restricted identifiers — generated code lives in
  // ESM modules which are always strict. `arguments` (ES) and `eval`
  // are most commonly hit by ObjC selectors like
  // `processWithInputs:arguments:output:error:`.
  "arguments",
  "eval",
]);

function _escapeReserved(name: string): string {
  return _JS_RESERVED.has(name) ? `${name}_` : name;
}

export function selectorToParamNames(sel: string): string[] {
  // "setDesiredAccuracy:" -> ["value"]  (single-arg setter)
  // "locationManager:didUpdateLocations:" -> ["locationManager", "didUpdateLocations"]
  // "performSelector:withObject:withObject:" -> ["selector_", "withObject", "withObject_2"]
  //   (NSObject inherits this — same keyword twice; TS forbids duplicate
  //   bindings in a parameter list, so rename second+ occurrences.)
  const parts = sel
    .split(":")
    .filter(Boolean);
  if (parts.length === 0) return [];
  // Single-arg setter: "set<Property>:" → param name is camelCase property name
  if (parts.length === 1 && /^set[A-Z]/.test(parts[0])) {
    const prop = parts[0].slice(3); // strip "set"
    return [
      _escapeReserved(
        prop
          .charAt(0)
          .toLowerCase() + prop.slice(1),
      ),
    ];
  }
  const seen = new Map<string, number>();
  return parts.map((p, i) => {
    const clean = p.replace(/^[A-Z]/, (c) => c.toLowerCase());
    const base = _escapeReserved(clean || `arg${i}`);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  });
}

/** A Swift class's name can hold what an identifier cannot, `Charts.Item`. */
export function identifier(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}
