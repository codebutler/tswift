import { CString, dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { DlsymHelper } from "../runtime/dlsym-helper";
import { keepAlive } from "../runtime/native-bytes";
import { runtime, type ObjCRuntime } from "./runtime";
export { autoreleasepool } from "./autorelease-pool";

function cstr(s: string): Buffer {
  return Buffer.from(s + "\0");
}

// Loaded for its classes.
new DlsymHelper().openFramework("AppKit");

const libobjc = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
  sel_registerName: { args: [FFIType.cstring], returns: FFIType.u64 },
  class_getInstanceMethod: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  method_getImplementation: { args: [FFIType.u64], returns: FFIType.u64 },
});

const _msg0 = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_msgSend: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
}).symbols.objc_msgSend;

const _msg1u = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_msgSend: { args: [FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.u64 },
}).symbols.objc_msgSend;

const _msg1i = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_msgSend: { args: [FFIType.u64, FFIType.u64, FFIType.i64], returns: FFIType.u64 },
}).symbols.objc_msgSend;

const _msgI32 = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_msgSend: { args: [FFIType.u64, FFIType.u64], returns: FFIType.i32 },
}).symbols.objc_msgSend;

const _msgF64 = dlopen("/usr/lib/libobjc.A.dylib", {
  objc_msgSend: { args: [FFIType.u64, FFIType.u64], returns: FFIType.f64 },
}).symbols.objc_msgSend;

/**
 * High-level Proxy-based ObjC runtime.
 *
 * Usage:
 *   objc.import("AppKit");
 *   const app = objc.NSApplication.sharedApplication();
 *   const window = objc.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(rect, 15, 2, false);
 */
export const objc: ObjCRuntime = Object.assign(runtime, {
  cls(name: string): bigint {
    const result = libobjc.symbols.objc_getClass(cstr(name)) as bigint;
    if (result === 0n) throw new Error(`ObjC class not found: ${name}`);
    return result;
  },

  sel(name: string): bigint {
    return libobjc.symbols.sel_registerName(cstr(name)) as bigint;
  },

  msg0(obj: bigint, selName: string): bigint {
    return _msg0(obj, objc.sel(selName)) as bigint;
  },

  msg1u(obj: bigint, selName: string, arg: bigint): bigint {
    return _msg1u(obj, objc.sel(selName), arg) as bigint;
  },

  msg1i(obj: bigint, selName: string, arg: number): bigint {
    return _msg1i(obj, objc.sel(selName), arg) as bigint;
  },

  msgI32(obj: bigint, selName: string): number {
    return _msgI32(obj, objc.sel(selName)) as number;
  },

  msgF64(obj: bigint, selName: string): number {
    return _msgF64(obj, objc.sel(selName)) as number;
  },

  readNSString(p: bigint): string {
    if (p === 0n) return "";
    const utf8 = objc.msg0(p, "UTF8String");
    return utf8 === 0n ? "" : new CString(Number(utf8) as Pointer).toString();
  },

  nsString(s: string): bigint {
    const utf8 = cstr(s);
    const string = objc.msg1u(objc.cls("NSString"), "stringWithUTF8String:", BigInt(ptr(utf8)));
    keepAlive(utf8);
    return string;
  },

  getIMP(clsPtr: bigint, selPtr: bigint): number {
    const method = libobjc.symbols.class_getInstanceMethod(clsPtr, selPtr) as bigint;
    return Number(libobjc.symbols.method_getImplementation(method) as bigint);
  },
});
