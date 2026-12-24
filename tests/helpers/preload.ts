/**
 * Before any test, and so before SwiftUI is loaded.
 *
 * SwiftUI skips the body of a view that equals the last one. It works out how to
 * compare a type on another thread, and until it has, compares the bytes, which
 * differ. A body then runs once more than it has to. Swift apps do the same;
 * see "SwiftUI can run a body once more" in .claude/rules/testing.md.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";

const libc = dlopen("/usr/lib/libSystem.B.dylib", {
  setenv: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
});
const [name, value] = [Buffer.from("AG_ASYNC_LAYOUTS\0"), Buffer.from("0\0")];
if (libc.symbols.setenv(ptr(name), ptr(value), 1) !== 0) throw new Error("setenv failed");
