import { describe, expect, test } from "bun:test";
import { makeCHStrokeProvider } from "tswift/objc/PencilKit/protocols/CHStrokeProvider";
import { objcMsgSafeInvocationFull } from "tswift/internal/objc/runtime";

/**
 * The generated protocol synthesis, end to end.
 *
 * `-[CHStrokeProvider drawingCanvasSize]` returns a CGSize.
 */
describe("a generated protocol conformance with an aggregate return", () => {
  test("drawingCanvasSize delivers both doubles back to Objective-C", () => {
    const impl = makeCHStrokeProvider({
      drawingCanvasSize: () => ({ width: 1024.5, height: 768.25 }),
    });
    const r = objcMsgSafeInvocationFull(impl._ptr, "drawingCanvasSize", [], 16);
    expect(r.ok).toBe(true);
    expect(r.size).toBe(16);
    const v = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
    expect(v.getFloat64(0, true)).toBe(1024.5);
    expect(v.getFloat64(8, true)).toBe(768.25);
  });

  test("the value comes from the JS closure on every call, not from a snapshot", () => {
    let w = 1;
    const impl = makeCHStrokeProvider({ drawingCanvasSize: () => ({ width: w, height: w * 2 }) });
    const read = (): number[] => {
      const r = objcMsgSafeInvocationFull(impl._ptr, "drawingCanvasSize", [], 16);
      const v = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
      return [v.getFloat64(0, true), v.getFloat64(8, true)];
    };
    expect(read()).toEqual([1, 2]);
    w = 9;
    expect(read()).toEqual([9, 18]);
  });
});
