/**
 * ObjC type encoding parser.
 *
 * Parses the type encoding string from method_getTypeEncoding() into
 * a structured signature with return type, argument types, and struct
 * field layouts (for correct HFA passing).
 *
 * Encoding format: <return-type><total-size><arg0-type><arg0-offset>...
 * First two args are always self (@) and _cmd (:) — we skip them.
 *
 * Type codes:
 *   @ = object (id)      # = Class           : = SEL
 *   c/C = int8/uint8     s/S = int16/uint16  i/I = int32/uint32
 *   l/L = int32/uint32   q/Q = int64/uint64  f = float  d = double
 *   B = bool             v = void            * = char*
 *   ^ = pointer          {Name=fields} = struct   @? = block
 */

export interface StructLayout {
  name: string;
  fields: string[]; // "double", "float", "int32", "uint64", etc.
  /** Where each field is, those of structs inside it included. */
  offsets: number[];
  size: number;
  alignment: number;
  /**
   * True when the field list does NOT reproduce the struct's real layout.
   *
   * A union, a C array, a bitfield or an unrecognized type code is flattened
   * to a single placeholder, so the field list no longer accounts for the
   * bytes the struct actually occupies. Anything that needs real offsets — an
   * aggregate return, for instance — must refuse rather than compute from it.
   */
  approximate?: boolean;
}

export interface ObjCSignature {
  returnType: string;
  args: string[];
  raw: string;
  structArgs?: Map<number, StructLayout>; // arg index → struct layout
  structReturn?: StructLayout; // if return type is a struct
  /** Whether the encoding leaves out how the result or an argument is passed: a
   *  union, a vector, or a struct whose fields it does not have. */
  approximate?: boolean;
}

/** Where a method's result is among its arguments, which count from 0. */
export const RESULT = -1;

/** A scalar by its name here, or a struct. */
export type CType = string | StructLayout;

export const argumentTypes = (sig: ObjCSignature): CType[] =>
  sig.args.map((type, i) => sig.structArgs?.get(i) ?? type);
export const resultType = (sig: ObjCSignature): CType => sig.structReturn ?? sig.returnType;

/** Why a method cannot be called, or written in TypeScript, or null if it can. */
export function whyUnpassable(selector: string, sig: ObjCSignature): string | null {
  // Clang writes nothing at all for a vector.
  if (sig.args.length !== selector.split(":").length - 1)
    return "an argument that the encoding leaves out";
  return sig.approximate ? "a type whose encoding does not say how it is passed" : null;
}

/** The size of a scalar, which is its alignment too. */
export function scalarSize(type: string): number {
  switch (type) {
    case "void":
      return 0;
    case "bool":
    case "int8":
    case "uint8":
      return 1;
    case "int16":
    case "uint16":
      return 2;
    case "int32":
    case "uint32":
    case "float":
      return 4;
    default:
      return 8;
  }
}

export function parseEncoding(encoding: string): ObjCSignature {
  let pos = 0;
  /** Bumped whenever a type is flattened to a placeholder; see StructLayout.approximate. */
  let approximations = 0;

  function advance(): string {
    return encoding[pos++];
  }
  function skipDigits(): void {
    while (pos < encoding.length && /[0-9]/.test(encoding[pos])) pos++;
  }

  interface TypeResult {
    type: string;
    structLayout?: StructLayout;
  }

  function parseOneType(): TypeResult {
    if (pos >= encoding.length) return { type: "void" };
    const ch = advance();

    switch (ch) {
      case "v":
        return { type: "void" };
      case "@":
        if (pos < encoding.length && encoding[pos] === "?") {
          pos++;
          // Optional Clang extended block encoding: `@?<retType argTypes...>`.
          // Skip the angle-bracketed body so subsequent characters aren't
          // mis-parsed as standalone type tokens. `block-signature.ts` reads it.
          if (pos < encoding.length && encoding[pos] === "<") {
            pos++; // consume '<'
            let depth = 1;
            while (pos < encoding.length && depth > 0) {
              const c = encoding[pos++];
              if (c === "<") depth++;
              else if (c === ">") depth--;
            }
          }
          return { type: "block" };
        }
        // Some encodings put a quoted class name after `@`: `@"NSString"`.
        // Skip it; concrete class info isn't preserved past `id` per Apple's
        // encoding spec anyway.
        if (pos < encoding.length && encoding[pos] === '"') {
          pos++;
          while (pos < encoding.length && encoding[pos] !== '"') pos++;
          if (pos < encoding.length) pos++;
        }
        return { type: "object" };
      case "#":
        return { type: "class" };
      case ":":
        return { type: "selector" };
      case "c":
        return { type: "int8" };
      case "C":
        return { type: "uint8" };
      case "s":
        return { type: "int16" };
      case "S":
        return { type: "uint16" };
      case "i":
        return { type: "int32" };
      case "I":
        return { type: "uint32" };
      case "l":
        return { type: "int32" };
      case "L":
        return { type: "uint32" };
      case "q":
        return { type: "int64" };
      case "Q":
        return { type: "uint64" };
      case "f":
        return { type: "float" };
      case "d":
        return { type: "double" };
      case "B":
        return { type: "bool" };
      // `unsigned char *` too: bytes, which need not be text nor end in a zero.
      case "*":
        return { type: "pointer" };
      case "^": {
        // What it points to changes nothing about the pointer.
        const before = approximations;
        parseOneType();
        approximations = before;
        return { type: "pointer" };
      }
      case "{":
        return parseStruct();
      // C arrays: `[N type]` — opaque to JS at this layer; treat as pointer
      // (the array decays to a pointer at the ABI boundary anyway).
      case "[": {
        // Skip count digits.
        while (pos < encoding.length && encoding[pos] >= "0" && encoding[pos] <= "9") pos++;
        // Parse element type.
        parseOneType();
        // Consume closing ']'.
        if (pos < encoding.length && encoding[pos] === "]") pos++;
        approximations++;
        return { type: "pointer" };
      }
      // Unions: `(Name=fields)` — like structs but use union memory layout.
      // We treat the union as an opaque pointer at the JS layer (no field
      // marshaling — the user must read it themselves).
      case "(": {
        // Skip up to '=' or ')'.
        while (pos < encoding.length && encoding[pos] !== "=" && encoding[pos] !== ")") pos++;
        if (pos < encoding.length && encoding[pos] === "=") {
          pos++;
          // Parse fields until ')'.
          while (pos < encoding.length && encoding[pos] !== ")") parseOneType();
        }
        if (pos < encoding.length && encoding[pos] === ")") pos++;
        approximations++;
        return { type: "pointer" };
      }
      // Bitfields: `bN` — N-bit bitfield. Pack as the smallest fitting int.
      case "b": {
        let nStr = "";
        while (pos < encoding.length && encoding[pos] >= "0" && encoding[pos] <= "9") {
          nStr += encoding[pos++];
        }
        const n = parseInt(nStr || "0", 10);
        approximations++;
        if (n <= 8) return { type: "uint8" };
        if (n <= 16) return { type: "uint16" };
        if (n <= 32) return { type: "uint32" };
        return { type: "uint64" };
      }
      // `?` standalone (without prefix `@`) — opaque function pointer.
      case "?":
        return { type: "pointer" };
      // `const char *` is text.
      case "r":
        if (encoding[pos] !== "*") return parseOneType();
        pos++;
        return { type: "cstring" };
      // Qualifiers — skip and parse the underlying type
      case "n":
      case "N":
      case "o":
      case "O":
      case "R":
      case "V":
        return parseOneType();
      // Unrecognized character — keep parsing forward but mark the type as
      // a documented "opaque" pointer so downstream emitters see something
      // they can handle rather than `unknown`. If a new SDK introduces a
      // type code we miss, the wrapper-method body still typechecks.
      default:
        approximations++;
        return { type: "pointer" };
    }
  }

  function parseStruct(): TypeResult {
    // {Name=fields} or {Name}
    let name = "";
    while (pos < encoding.length && encoding[pos] !== "=" && encoding[pos] !== "}") {
      name += advance();
    }

    const fields: string[] = [];
    const offsets: number[] = [];
    let end = 0;
    let alignment = 1;
    const place = (size: number, align: number): number => {
      const at = Math.ceil(end / align) * align;
      end = at + size;
      alignment = Math.max(alignment, align);
      return at;
    };
    const approxBefore = approximations;
    let nestedApproximate = false;

    if (pos < encoding.length && encoding[pos] === "=") {
      advance(); // skip =
      // Parse struct fields — may be nested structs
      while (pos < encoding.length && encoding[pos] !== "}") {
        const field = parseOneType();
        if (field.structLayout) {
          // Flatten nested struct fields (e.g., CGRect contains CGPoint + CGSize)
          const { size, alignment, offsets: inner } = field.structLayout;
          const at = place(size, alignment);
          fields.push(...field.structLayout.fields);
          offsets.push(...inner.map((offset) => at + offset));
          if (field.structLayout.approximate) nestedApproximate = true;
        } else if (field.type !== "void") {
          fields.push(field.type);
          offsets.push(place(scalarSize(field.type), scalarSize(field.type)));
        }
      }
    }

    if (pos < encoding.length && encoding[pos] === "}") pos++;

    // Anonymous structs (`{?=...}`) and unnamed structs both normalize to
    // a synthetic name so downstream emitters can treat them uniformly.
    const cleanName = name === "" || name === "?" ? "AnonStruct" : name;
    // Empty-fields struct (`{vec2=}` from Clang's stripped-down encoding for
    // SIMD types) — we can't marshal without the field layout. Surface it as
    // an opaque pointer so the wrapper still typechecks.
    if (fields.length === 0) {
      approximations++;
      return { type: "pointer" };
    }
    const layout: StructLayout = {
      name: cleanName,
      fields,
      offsets,
      size: Math.ceil(end / alignment) * alignment,
      alignment,
    };
    if (nestedApproximate || approximations !== approxBefore) layout.approximate = true;
    return { type: cleanName, structLayout: layout };
  }

  // Parse return type
  const retResult = parseOneType();
  skipDigits(); // skip total size

  // Parse all args (including self and _cmd)
  const allArgs: TypeResult[] = [];
  while (pos < encoding.length) {
    // An array that is an argument is the address of one.
    const before = approximations;
    const isArray = encoding[pos] === "[";
    allArgs.push(parseOneType());
    if (isArray) approximations = before;
    skipDigits(); // skip offset
  }

  // Skip self (arg 0) and _cmd (arg 1), keep user args
  const userArgs = allArgs.slice(2);
  const args = userArgs.map((a) => a.type);

  // Collect struct layouts
  let structArgs: Map<number, StructLayout> | undefined;
  for (let i = 0; i < userArgs.length; i++) {
    if (userArgs[i].structLayout && userArgs[i].structLayout!.fields.length > 0) {
      if (!structArgs) structArgs = new Map();
      structArgs.set(i, userArgs[i].structLayout!);
    }
  }

  let structReturn: StructLayout | undefined;
  if (retResult.structLayout && retResult.structLayout.fields.length > 0) {
    structReturn = retResult.structLayout;
  }

  return {
    returnType: retResult.type,
    args,
    raw: encoding,
    structArgs,
    structReturn,
    ...(approximations > 0 ? { approximate: true } : {}),
  };
}
