/** Objects that conform to an Objective-C protocol, made of TypeScript
 *  functions. The files in `generated/objc/<Framework>/protocols/` use it. */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { encodedBlock } from "./block";
import { createImplementation, type Callback } from "./callback";
import { argumentTypes, parseEncoding, RESULT, resultType } from "./encoding";
import { givesAway } from "./members";
import { importFrameworkPath, wrapInstance } from "./runtime";

const { u64, bool, void: nothing } = FFIType;
const { symbols: objc } = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: u64 },
  objc_getProtocol: { args: [FFIType.cstring], returns: u64 },
  objc_allocateClassPair: { args: [u64, FFIType.cstring, u64], returns: u64 },
  objc_registerClassPair: { args: [u64], returns: nothing },
  object_getClass: { args: [u64], returns: u64 },
  class_addProtocol: { args: [u64, u64], returns: bool },
  class_addMethod: { args: [u64, u64, u64, FFIType.ptr], returns: bool },
  class_createInstance: { args: [u64, u64], returns: u64 },
  sel_registerName: { args: [FFIType.cstring], returns: u64 },
});

/** By the name a function has in TypeScript, the selectors it implements, after
 *  `+` or `-`, each followed by its encoding, which has the types of its blocks. */
export type ProtocolMethods = Readonly<Record<string, readonly string[]>>;
export type Implementation = Readonly<Record<string, Callback | undefined>>;

const cstr = (text: string): Buffer => Buffer.from(`${text}\0`);
let made = 0;

/** An object with the methods that `functions` has. It lives as long as the
 *  program: what it is given to seldom keeps it, as a delegate's owner does not. */
export function implement<P extends { readonly _ptr: bigint }>(
  protocol: string | null,
  frameworkPath: string,
  methods: ProtocolMethods,
  functions: object,
): P {
  importFrameworkPath(frameworkPath);
  const cls = objc.objc_allocateClassPair(
    objc.objc_getClass(cstr("NSObject")) as bigint,
    cstr(`TSwift_${protocol ?? "Object"}_${++made}`),
    0n,
  ) as bigint;
  if (cls === 0n)
    throw new Error(`Objective-C has no class for an object that conforms to ${protocol}`);
  if (protocol !== null) {
    const conformsTo = objc.objc_getProtocol(cstr(protocol)) as bigint;
    // A library has one only if something in it was compiled to use it.
    if (conformsTo !== 0n) objc.class_addProtocol(cls, conformsTo);
  }
  for (const [name, selectors] of Object.entries(methods)) {
    const fn = (functions as Implementation)[name];
    if (fn === undefined) continue;
    for (let i = 0; i < selectors.length; i += 2) {
      const selector = selectors[i]!.slice(1);
      const isClassMethod = selectors[i]!.startsWith("+");
      const types = selectors[i + 1]!;
      const encoding = cstr(types);
      const sig = parseEncoding(types);
      const args = argumentTypes(sig).map((type, at) =>
        type === "block" ? encodedBlock(types, at) : type,
      );
      const result = resultType(sig);
      const implementation = createImplementation(
        {
          args,
          result: result === "block" ? encodedBlock(types, RESULT) : result,
          givesAway: givesAway(selector, isClassMethod),
        },
        fn.bind(functions),
      );
      objc.class_addMethod(
        isClassMethod ? (objc.object_getClass(cls) as bigint) : cls,
        objc.sel_registerName(cstr(selector)) as bigint,
        implementation,
        ptr(encoding),
      );
    }
  }
  objc.objc_registerClassPair(cls);
  // The first reference is nobody's, which is what keeps it.
  // It is a Proxy, which finds the methods of the class that was just made.
  return wrapInstance(objc.class_createInstance(cls, 0n) as bigint, false) as unknown as P;
}
